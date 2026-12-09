import test from "node:test";
import assert from "node:assert/strict";
import { RoomManager } from "../RoomManager.js";
import { ERR, GAME_MODE } from "../protocol.js";
import {
  buildRoomInviteUrl,
  parseRoomInviteInput,
  formatInviteRemaining,
  pickShareableOrigin,
  resolveClientInviteExpiresAt,
} from "../../public/js/room_utils.js";

function makeFakeWs() {
  const sent = [];
  return {
    closed: false,
    sent,
    sendJson(obj) { sent.push(obj); return true; },
    sendText(txt) { sent.push(JSON.parse(txt)); return true; },
    sendPing() { return true; },
    close() { this.closed = true; },
  };
}

test("Room creates 6-char code, inviteToken, and 30-min default expiry without leaking token in summary", () => {
  let now = 1_000_000;
  const mgr = new RoomManager(() => now);
  const hostWs = makeFakeWs();
  const host = mgr.handleHello(hostWs, { name: "HostUser" });

  const res = mgr.createRoom(host, { name: "Phong Vip", mode: GAME_MODE.TDM, password: "secret" });
  assert.equal(res.ok, true);
  const room = res.room;

  assert.match(room.code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  assert.ok(typeof room.inviteToken === "string" && room.inviteToken.length >= 8);
  assert.equal(room.inviteExpiresAt, now + 30 * 60 * 1000);

  const summary = mgr.listRooms()[0];
  assert.equal(summary.code, room.code);
  assert.equal(summary.hasPassword, true);
  assert.equal(summary.inviteToken, undefined);

  const serialized = room.serializeRoom();
  assert.equal(serialized.code, room.code);
  assert.equal(serialized.inviteToken, room.inviteToken);
  assert.equal(serialized.inviteExpiresAt, room.inviteExpiresAt);
  assert.equal(serialized.inviteRemainingMs, 30 * 60 * 1000);

  // Even if client clock is +8 hours ahead of server clock, resolveClientInviteExpiresAt anchors to clientNow + inviteRemainingMs
  const skewedClientNow = now + 8 * 3600 * 1000;
  const clientExp = resolveClientInviteExpiresAt(serialized, skewedClientNow);
  const rem = formatInviteRemaining(clientExp, skewedClientNow);
  assert.equal(rem.expired, false);
  assert.equal(rem.label, "30:00");

  // Guard against null/missing inviteRemainingMs & inviteExpiresAt from older servers
  const legacyExp = resolveClientInviteExpiresAt({ code: "ABC234", inviteRemainingMs: null }, skewedClientNow);
  const legacyRem = formatInviteRemaining(legacyExp, skewedClientNow);
  assert.equal(legacyRem.expired, false);
  assert.equal(legacyRem.label, "30:00");

  // Online HTTPS origin + sub-path builds & parses cleanly
  const onlineOrigin = pickShareableOrigin("https://allmightntd.github.io", ["http://10.10.0.224:3001/FPS.html"]);
  assert.equal(onlineOrigin, "https://allmightntd.github.io");
  const onlineUrl = buildRoomInviteUrl({
    baseOrigin: onlineOrigin,
    pathname: "/fps-shooting/FPS.html",
    roomCode: "ABC234",
    inviteToken: "tok999",
  });
  assert.equal(onlineUrl, "https://allmightntd.github.io/fps-shooting/FPS.html?room=ABC234&invite=tok999");
  assert.deepEqual(parseRoomInviteInput(onlineUrl), { roomCode: "ABC234", inviteToken: "tok999" });
});

test("Invite link joins Private room by code+token without password, rejects expired/invalid, and refreshes cleanly", () => {
  let now = 5_000_000;
  const mgr = new RoomManager(() => now);
  const host = mgr.handleHello(makeFakeWs(), { name: "Host" });
  const guest1 = mgr.handleHello(makeFakeWs(), { name: "Guest1" });
  const guest2 = mgr.handleHello(makeFakeWs(), { name: "Guest2" });
  const guest3 = mgr.handleHello(makeFakeWs(), { name: "Guest3" });

  const { room } = mgr.createRoom(host, { name: "Private TDM", password: "123" });
  const oldToken = room.inviteToken;

  // 1. Valid invite token joins Private room without password
  const j1 = mgr.joinRoom(guest1, room.code, null, null, null, undefined, oldToken);
  assert.equal(j1.ok, true);

  // 2. Manual code join without password or token fails with WRONG_PASSWORD
  const jBadPw = mgr.joinRoom(guest2, room.code, null);
  assert.equal(jBadPw.ok, false);
  assert.equal(jBadPw.code, ERR.WRONG_PASSWORD);

  // Manual code join WITH password succeeds
  const jGoodPw = mgr.joinRoom(guest2, room.code, "123");
  assert.equal(jGoodPw.ok, true);

  // 3. Tampered invite token fails with INVITE_INVALID
  const jBadTok = mgr.joinRoom(guest3, room.code, null, null, null, undefined, "wrong_tok");
  assert.equal(jBadTok.ok, false);
  assert.equal(jBadTok.code, ERR.INVITE_INVALID);

  // 4. Non-host cannot refresh invite
  const rNonHost = room.refreshInvite(guest1.id, 15, now);
  assert.equal(rNonHost.ok, false);
  assert.equal(rNonHost.code, ERR.NOT_HOST);

  // 5. Host refreshes invite to 15 min -> oldToken invalidated, new token works
  const rHost = room.refreshInvite(host.id, 15, now);
  assert.equal(rHost.ok, true);
  assert.notEqual(room.inviteToken, oldToken);
  assert.equal(room.inviteExpiresAt, now + 15 * 60 * 1000);

  const jOld = mgr.joinRoom(guest3, room.code, null, null, null, undefined, oldToken);
  assert.equal(jOld.ok, false);
  assert.equal(jOld.code, ERR.INVITE_INVALID);

  // 6. Advance past 15 min expiry -> INVITE_EXPIRED
  now += 15 * 60 * 1000 + 1;
  const jExp = mgr.joinRoom(guest3, room.code, null, null, null, undefined, room.inviteToken);
  assert.equal(jExp.ok, false);
  assert.equal(jExp.code, ERR.INVITE_EXPIRED);
});

test("room_utils invite URL builder, parser, countdown formatter, and LAN origin picker work cleanly", () => {
  const origin = pickShareableOrigin("http://localhost:3001", [
    "http://192.168.1.42:3001/FPS.html",
    "http://127.0.0.1:3001/FPS.html",
  ]);
  assert.equal(origin, "http://192.168.1.42:3001");

  const url = buildRoomInviteUrl({
    baseOrigin: origin,
    pathname: "/FPS.html",
    roomCode: "ab12cd",
    inviteToken: "Tok_99x",
  });
  assert.equal(url, "http://192.168.1.42:3001/FPS.html?room=AB12CD&invite=Tok_99x");

  const parsedUrl = parseRoomInviteInput(url);
  assert.deepEqual(parsedUrl, { roomCode: "AB12CD", inviteToken: "Tok_99x" });

  const parsedBare = parseRoomInviteInput("  ab12cd  ");
  assert.deepEqual(parsedBare, { roomCode: "AB12CD", inviteToken: null });

  assert.equal(parseRoomInviteInput("   "), null);

  const rem = formatInviteRemaining(1000 + 29 * 60 * 1000 + 45 * 1000, 1000);
  assert.equal(rem.expired, false);
  assert.equal(rem.urgent, false);
  assert.equal(rem.label, "29:45");

  const urgent = formatInviteRemaining(1000 + 75 * 1000, 1000);
  assert.equal(urgent.urgent, true);
  assert.equal(urgent.label, "01:15");

  const exp = formatInviteRemaining(1000, 2000);
  assert.equal(exp.expired, true);
  assert.equal(exp.label, "Hết hạn");
});

