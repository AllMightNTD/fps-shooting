"""Tổng hợp âm thanh nhân vật chạy trong game FPS (3 loại bề mặt).

Chạy:  python gen_footsteps.py
Xuất:  run_concrete.wav, run_dirt.wav, run_metal.wav  (stereo, 44.1 kHz, loop mượt)
"""
import numpy as np
from scipy.signal import butter, lfilter
from scipy.io import wavfile

SR = 44100
rng = np.random.default_rng(7)


def bp(x, lo, hi, order=3):
    b, a = butter(order, [lo / (SR / 2), hi / (SR / 2)], btype="band")
    return lfilter(b, a, x)


def lp(x, fc, order=3):
    b, a = butter(order, fc / (SR / 2), btype="low")
    return lfilter(b, a, x)


def hp(x, fc, order=3):
    b, a = butter(order, fc / (SR / 2), btype="high")
    return lfilter(b, a, x)


def env(n, attack_ms, decay_ms):
    t = np.arange(n) / SR
    a = np.clip(t / (attack_ms / 1000), 0, 1)
    d = np.exp(-t / (decay_ms / 1000))
    return a * d


def thump(dur_ms=140, f0=130, f1=48, decay_ms=38, gain=1.0):
    """Lực dậm xuống đất: sine quét tần thấp."""
    n = int(SR * dur_ms / 1000)
    t = np.arange(n) / SR
    f = f1 + (f0 - f1) * np.exp(-t / 0.025)
    phase = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(phase) * env(n, 1, decay_ms) * gain


def noise_burst(dur_ms, lo, hi, decay_ms, attack_ms=1.5, gain=1.0):
    n = int(SR * dur_ms / 1000)
    x = bp(rng.standard_normal(n), lo, hi)
    return x * env(n, attack_ms, decay_ms) * gain


def modal(freqs, decays_ms, amps, dur_ms=300):
    """Cộng hưởng kim loại: tổng các sin tắt dần."""
    n = int(SR * dur_ms / 1000)
    t = np.arange(n) / SR
    y = np.zeros(n)
    for f, d, a in zip(freqs, decays_ms, amps):
        f = f * rng.uniform(0.985, 1.015)
        y += a * np.sin(2 * np.pi * f * t + rng.uniform(0, 6.28)) * np.exp(-t / (d / 1000))
    return y


def crackle(dur_ms, density, lo, hi, gain=1.0):
    """Lạo xạo sỏi / lá khô: xung ngẫu nhiên thưa."""
    n = int(SR * dur_ms / 1000)
    x = np.zeros(n)
    k = max(1, int(density * dur_ms))
    idx = rng.integers(0, n, k)
    x[idx] = rng.uniform(-1, 1, k) * np.exp(-idx / (n * 0.5))
    x = bp(x, lo, hi, 2)
    return x * gain


def gear_rattle(dur_ms=110, gain=0.18):
    """Lục cục đồ trang bị: băng đạn, khóa, giáp nhẹ."""
    n = int(SR * dur_ms / 1000)
    out = np.zeros(n)
    for _ in range(rng.integers(2, 4)):
        start = rng.integers(0, int(n * 0.5))
        f = rng.uniform(2200, 5200)
        tick = noise_burst(25, f * 0.7, min(f * 1.4, 18000), 6, 0.3)
        out[start:start + len(tick)] += tick[: n - start]
    return out * gain


def make_step(surface):
    if surface == "concrete":
        body = thump(gain=0.85)
        heel = noise_burst(70, 1200, 5500, 14, gain=0.75)         # gót giày cứng
        scuff = noise_burst(110, 3000, 9000, 30, 8, gain=0.18)    # mũi giày lướt
        s = np.zeros(int(SR * 0.22))
        for part, off in ((body, 0), (heel, 0), (scuff, int(SR * 0.018))):
            s[off:off + len(part)] += part[: len(s) - off]
    elif surface == "dirt":
        body = thump(f0=110, f1=42, decay_ms=45, gain=0.9)
        soft = noise_burst(140, 200, 2200, 45, 4, gain=0.9)       # đất mềm
        grit = crackle(160, 0.35, 1500, 7000, gain=1.4)           # sỏi lạo xạo
        s = np.zeros(int(SR * 0.25))
        for part, off in ((body, 0), (soft, 0), (grit, int(SR * 0.01))):
            s[off:off + len(part)] += part[: len(s) - off]
    elif surface == "metal":
        body = thump(f0=150, f1=60, decay_ms=28, gain=0.55)
        clank = modal([190, 430, 810, 1290, 2140, 3350],
                      [90, 70, 55, 40, 28, 18],
                      [0.55, 0.5, 0.35, 0.3, 0.2, 0.12], dur_ms=260)
        tap = noise_burst(25, 2500, 9000, 6, 0.4, gain=0.7)
        s = np.zeros(int(SR * 0.28))
        for part, off in ((body, 0), (clank, 0), (tap, 0)):
            s[off:off + len(part)] += part[: len(s) - off]
    else:
        raise ValueError(surface)

    # đồ trang bị rung nhẹ sau khi chạm đất
    off = int(SR * 0.025)
    g = gear_rattle()
    s[off:off + len(g)] += g[: len(s) - off]
    return s / (np.max(np.abs(s)) + 1e-9)


def add_room(x, wet=0.12):
    """Phản xạ sớm rất nhẹ cho đỡ 'khô'."""
    out = x.copy()
    for delay_ms, g in ((17, 0.5), (31, 0.35), (53, 0.22), (79, 0.12)):
        d = int(SR * delay_ms / 1000)
        out[d:] += lp(x, 4000, 1)[:-d] * g * wet * 4
    return out


def render_loop(surface, bpm_steps=3.4, seconds=4.0, out="run.wav"):
    """Chạy nước rút: ~3.4 bước/giây, chân trái/phải xen kẽ, loop khép kín."""
    n_steps = int(round(bpm_steps * seconds))
    n_steps += n_steps % 2            # chẵn để L/R khớp khi loop
    interval = seconds / n_steps
    total = int(SR * seconds)
    L = np.zeros(total)
    R = np.zeros(total)

    for i in range(n_steps):
        s = make_step(surface)
        # biến thiên tự nhiên: biên độ, cao độ (resample), thời điểm
        rate = rng.uniform(0.94, 1.06)
        idx = np.arange(0, len(s) - 1, rate)
        s = np.interp(idx, np.arange(len(s)), s)
        s *= rng.uniform(0.82, 1.0)
        if i % 2 == 1:
            s *= 0.93                  # chân phải nhẹ hơn chút

        t0 = int((i * interval + rng.uniform(-0.008, 0.008)) * SR) % total
        pan = -0.3 if i % 2 == 0 else 0.3
        gl = np.sqrt((1 - pan) / 2)
        gr = np.sqrt((1 + pan) / 2)
        pos = (t0 + np.arange(len(s))) % total   # wrap để loop mượt
        L[pos] += s * gl
        R[pos] += s * gr

    L, R = add_room(L), add_room(R)
    # hơi cắt rumble cực thấp
    L, R = hp(L, 35, 1), hp(R, 35, 1)

    stereo = np.stack([L, R], axis=1)
    stereo = np.tanh(stereo * 0.9)               # soft clip
    stereo *= 0.7 / np.max(np.abs(stereo))       # ~ -3 dBFS
    wavfile.write(out, SR, (stereo * 32767).astype(np.int16))
    print(f"{out}: {seconds:.1f}s, {n_steps} bước")


if __name__ == "__main__":
    for surf in ("concrete", "dirt", "metal"):
        render_loop(surf, out=f"run_{surf}.wav")
