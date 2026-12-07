# Plan: góc nhìn thứ 3 (TPP) kiểu PUBG cho game FPS

> Ngày lập: 07/12/2026
> Stack: Python + Node.js + HTML (client chạy trên trình duyệt)
> Trạng thái: bản nháp, cần xác nhận phần "Giả định" ở mục 2

---

## 1. Mục tiêu và phạm vi

### Mục tiêu

Thêm chế độ nhìn từ phía sau nhân vật (third-person) vào game FPS hiện có, có cảm giác điều khiển gần với PUBG, và vẫn giữ được chế độ FPP hiện tại.

### Trong phạm vi

- Camera orbit sau lưng, lệch vai, đổi vai
- Spring arm có va chạm với môi trường
- Hiển thị và animation nhân vật local
- Ngắm và bắn đúng (tâm ngắm lấy từ camera)
- Chuyển FPP và TPP, ADS, free look
- Đồng bộ qua server và kiểm tra hit phía server
- Công cụ test tự động bằng Python

### Ngoài phạm vi (làm sau nếu cần)

- Cơ chế lean, nhảy qua vật cản, leo trèo
- Camera cinematic, kill cam, spectator
- Tùy chỉnh camera nâng cao trong menu (chỉ làm tùy chọn cơ bản)

---

## 2. Giả định (cần xác nhận)

| # | Giả định | Nếu sai thì sao |
|---|---|---|
| 1 | Client render bằng Three.js (hoặc engine 3D tương tự) trong trình duyệt | Nếu là Canvas 2D raycasting kiểu Wolfenstein, cách làm camera khác nhiều, cần viết lại mục 5 và 6 |
| 2 | Node.js là game server, giao tiếp qua WebSocket | Nếu dùng HTTP polling, phần đồng bộ cần thiết kế lại |
| 3 | Python dùng cho công cụ (bot, replay, đo hiệu năng), không chạy trong vòng lặp game | Nếu Python là server chính, chuyển phần "Server" sang Python |
| 4 | Server có dữ liệu va chạm (collider) của map | Nếu chưa có, cần thêm ở giai đoạn 6 |
| 5 | Nhân vật hiện đã có model 3D (dù chưa hiển thị cho chính người chơi) | Nếu chưa có, giai đoạn 3 tăng khối lượng đáng kể |

---

## 3. Tính năng tham chiếu từ PUBG

| Tính năng | Mô tả | Giai đoạn | Ưu tiên |
|---|---|---|---|
| Camera orbit sau lưng | Xoay quanh pivot ở đầu nhân vật | 1 | P0 |
| Lệch vai | Camera lệch sang vai phải, ngắm không bị che | 1 | P0 |
| Spring arm + va chạm | Camera bị kéo lại khi có tường chắn | 2 | P0 |
| Nhân vật hiển thị | Thấy thân người, xoay theo hướng chạy và hướng ngắm | 3 | P0 |
| Ngắm từ camera | Tâm ngắm lấy từ raycast camera, đạn đi từ nòng súng | 4 | P0 |
| Chuyển FPP/TPP | Phím V đổi chế độ | 5 | P0 |
| Đổi vai | Phím đổi vai trái/phải | 5 | P1 |
| ADS | Kéo camera sát lại hoặc vào FPP khi ngắm | 5 | P1 |
| Free look | Giữ phím để nhìn quanh, thân không xoay | 5 | P1 |
| Chế độ theo phòng | Phòng chỉ FPP, chỉ TPP, hoặc cả hai | 6 | P1 |
| Lean | Nghiêng người ngó qua góc | sau | P2 |

---

## 4. Hình minh họa

### 4.1. Nhìn từ bên hông: camera bị tường chặn

```
          ##
          ##
          ##
 (1) . . .##(2)--------(3)- - - - - - - - - (5)
          ##           H
          ##           H
 ==========##==========H=================== mặt đất
```

- (1) Camera lý tưởng, nằm xuyên qua tường nên không dùng được
- (2) Camera thật, bị kéo lại sát tường
- (3) Pivot, đặt ở đầu nhân vật, cao khoảng 1,6 m
- (4) Nhân vật (`H`), nhìn sang phải
- (5) Tâm ngắm
- Đoạn nối (2) với (3) là tay đòn (spring arm), bị rút ngắn khi có vật cản

### 4.2. Nhìn từ trên xuống: lệch vai và hướng đạn

```
              (5)
              /|
             / |
            /  |
          (P)  |
            \  |
             \ |
              \|
              (C)
```

- (P) Nhân vật
- (C) Camera, lệch về vai phải nên nhân vật nằm lệch trái màn hình
- (5) Tâm ngắm, nằm trên trục nhìn của camera
- Đường (P) tới (5) là hướng đạn thật sự: đạn đi từ nòng súng tới điểm mà camera đang ngắm

### 4.3. Luồng xử lý camera mỗi khung hình

```mermaid
flowchart LR
  A["Chuột: yaw, pitch"] --> B["Tính pivot và hướng nhìn"]
  B --> C["Raycast tay đòn"]
  C --> D["Đặt camera và damping"]
  D --> E["Raycast từ tâm camera"]
  E --> F["Hướng nòng súng và crosshair"]
  F --> G["Gửi input lên server"]
```

### 4.4. Các phần của game bị ảnh hưởng

```mermaid
flowchart LR
  subgraph Client["Client (HTML + JS)"]
    CR["Camera rig"] --> AIM["Aim và tâm ngắm"] --> CH["Nhân vật 3D"]
  end
  subgraph Server["Server (Node.js)"]
    ST["Đồng bộ trạng thái"] --> HIT["Kiểm tra hit"]
  end
  PY["Công cụ Python"]
  Client <-->|WebSocket| Server
  PY -.->|bot, replay| Server
```

> Hai sơ đồ mermaid hiển thị được trên GitHub, VS Code (có extension Markdown Mermaid) và hầu hết trình xem markdown hiện đại. Hai hình ASCII ở 4.1 và 4.2 hiển thị ở mọi nơi.

---

## 5. Các giai đoạn triển khai

Kích thước: S (nhỏ), M (vừa), L (lớn). Ước lượng tương đối, chưa dựa trên codebase thật.

### Giai đoạn 0: Chuẩn bị (S)

- [ ] Tách logic camera ra module riêng `CameraController`
- [ ] Thêm state `viewMode` (`FPP` hoặc `TPP`) và file cấu hình `TPP_CONFIG`
- [ ] Kiểm tra hiện trạng: nhân vật local đang ẩn hay chưa có model
- [ ] Liệt kê các chỗ trong code đang dùng `camera.position` làm vị trí mắt (bắn, âm thanh, UI, đồng bộ)

Kiểm tra: FPP chạy y như cũ sau khi refactor.

### Giai đoạn 1: Camera orbit cơ bản (M)

- [ ] Pivot đặt ở đầu nhân vật, cao khoảng 1,6 m
- [ ] Chuột điều khiển yaw và pitch, giới hạn pitch khoảng -60° đến +60°
- [ ] Camera đặt sau pivot theo hướng nhìn, cách `armLength`
- [ ] Thêm `shoulderOffset` (lệch ngang theo vector phải của nhân vật)

Kiểm tra: xoay quanh nhân vật mượt, không giật, không lật ngược.

### Giai đoạn 2: Spring arm và va chạm (M)

- [ ] Raycast từ pivot tới vị trí camera lý tưởng
- [ ] Nếu trúng vật cản: rút ngắn tay đòn, chừa khoảng đệm khoảng 0,2 m
- [ ] Damping bất đối xứng: kéo vào nhanh, trượt ra chậm
- [ ] Chặn camera không chui xuống đất
- [ ] Dùng collider đơn giản (box) để raycast, không raycast mesh chi tiết

Kiểm tra: đứng sát tường, quay camera hết cỡ, camera không xuyên và không rung.

### Giai đoạn 3: Nhân vật và animation local (L)

- [ ] Hiển thị model nhân vật cho chính người chơi
- [ ] Thân xoay theo hướng di chuyển, nửa trên xoay theo pitch (aim offset)
- [ ] Ẩn hoặc làm mờ model khi camera quá gần (dưới khoảng 0,5 m)
- [ ] Súng cầm đúng tay, đúng hướng ngắm

Kiểm tra: nhìn lên, nhìn xuống, chạy ngang, thân và tay xoay hợp lý.

### Giai đoạn 4: Ngắm và bắn đúng (M)

- [ ] Raycast từ tâm camera ra thế giới để lấy điểm ngắm
- [ ] Đạn đi từ nòng súng tới điểm ngắm
- [ ] Nếu có vật chắn giữa nòng súng và điểm ngắm, đạn trúng vật chắn (tránh bắn xuyên tường khi camera nhìn qua được)
- [ ] Crosshair đặt đúng vị trí điểm ngắm trên màn hình

Kiểm tra: bắn sát tường và quanh góc, điểm trúng khớp với những gì người chơi thấy.

### Giai đoạn 5: Tính năng kiểu PUBG (M)

- [ ] Phím V chuyển FPP và TPP, có chuyển cảnh ngắn (lerp tay đòn, không cắt đột ngột)
- [ ] Đổi vai trái/phải (lerp `shoulderOffset`)
- [ ] ADS: thu ngắn tay đòn hoặc vào FPP, giảm FOV
- [ ] Free look: giữ phím để xoay camera mà thân không xoay
- [ ] Tùy chọn FOV và độ mượt camera trong menu

Kiểm tra: chuyển qua lại giữa các chế độ liên tục không mất tâm ngắm, không giật.

### Giai đoạn 6: Mạng và server (L)

- [ ] Client gửi input gồm `seq`, `yaw`, `pitch`, di chuyển, bắn
- [ ] Server tự dựng vị trí mắt từ vị trí nhân vật, không tin vị trí camera từ client
- [ ] Server raycast kiểm tra hit, dùng collider của map
- [ ] Đồng bộ `yaw`, `pitch`, `viewMode` để người chơi khác thấy đúng tư thế
- [ ] Cấu hình theo phòng: `viewModes: ["FPP"]`, `["TPP"]` hoặc `["FPP", "TPP"]`

Kiểm tra: hit trên server khớp với client, client cố gửi dữ liệu giả bị từ chối.

### Giai đoạn 7: Test và tinh chỉnh (M)

- [ ] Script Python giả lập nhiều bot, đo FPS và độ trễ
- [ ] Playtest, chỉnh thông số theo cảm giác
- [ ] Test trên nhiều trình duyệt và độ phân giải
- [ ] Sửa lỗi camera ở các map có góc hẹp

Kiểm tra: xem mục 9 (tiêu chí hoàn thành).

---

## 6. Thông số khởi điểm

Đây là giá trị khởi đầu để tinh chỉnh, không phải số liệu chính thức của PUBG.

```js
export const TPP_CONFIG = {
  armLength: 3.0,        // m, tay đòn mặc định (thử 2.5 - 3.5)
  armMin: 0.3,           // m, ngắn nhất khi bị chặn
  shoulderOffset: 0.6,   // m, lệch vai
  pivotHeight: 1.6,      // m, độ cao pivot
  pitchMin: -60,         // độ
  pitchMax: 60,          // độ
  dampOut: 8,            // trượt ra (chậm)
  dampIn: 25,            // kéo vào (nhanh)
  collisionPadding: 0.2, // m
  fov: { fpp: 90, tpp: 80, ads: 60 },
};
```

---

## 7. Mẫu code

### 7.1. Client: cập nhật camera (Three.js)

Tên hàm có thể khác nếu bạn dùng engine khác.

```js
function updateCamera(dt) {
  const dir = new THREE.Vector3(0, 0, 1)
    .applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(yawQuat);

  const pivot = player.position.clone()
    .add(new THREE.Vector3(0, TPP_CONFIG.pivotHeight, 0))
    .addScaledVector(right, shoulder);

  const ideal = pivot.clone().addScaledVector(dir, -armLength);

  raycaster.set(pivot, ideal.clone().sub(pivot).normalize());
  const hit = raycaster.intersectObjects(colliders)[0];
  const safeDist = hit
    ? Math.max(TPP_CONFIG.armMin, hit.distance - TPP_CONFIG.collisionPadding)
    : armLength;

  currentDist = THREE.MathUtils.damp(
    currentDist,
    safeDist,
    hit ? TPP_CONFIG.dampIn : TPP_CONFIG.dampOut,
    dt
  );

  camera.position.copy(pivot).addScaledVector(dir, -currentDist);
  camera.lookAt(pivot.clone().addScaledVector(dir, 50));
}
```

### 7.2. Server: xử lý phát bắn (Node.js, pseudo-code)

Các hàm `worldRaycast`, `muzzlePosition`, `clampPitch`... là hàm giả định, bạn thay bằng hàm của game.

```js
function resolveShot(player, input) {
  // Server tự dựng ray ngắm từ trạng thái nó biết, bỏ qua vị trí camera client gửi lên
  const pitch = clampPitch(input.pitch);
  const pivot = add(player.pos, { x: 0, y: EYE_HEIGHT, z: 0 });
  const aimDir = directionFromAngles(input.yaw, pitch);

  // 1. Điểm ngắm: ray từ pivot theo hướng ngắm
  const aimHit = worldRaycast(pivot, aimDir, MAX_RANGE);
  const aimPoint = aimHit ? aimHit.point : add(pivot, scale(aimDir, MAX_RANGE));

  // 2. Đạn đi từ nòng súng tới điểm ngắm
  const muzzle = muzzlePosition(player);
  const shotDir = normalize(sub(aimPoint, muzzle));
  return worldRaycast(muzzle, shotDir, MAX_RANGE); // trúng người hay vật chắn
}
```

### 7.3. Python: bot test tải (`pip install websockets`)

Định dạng message dưới đây là placeholder, bạn đổi cho khớp giao thức của game.

```python
import asyncio
import json
import random
import websockets

URL = "ws://localhost:3000"
N_BOTS = 20

async def bot(i):
    seq = 0
    yaw = 0.0
    async with websockets.connect(URL) as ws:
        while True:
            seq += 1
            yaw += random.uniform(-0.1, 0.1)
            await ws.send(json.dumps({
                "type": "input",
                "seq": seq,
                "move": [0, 1],
                "yaw": yaw,
                "pitch": 0.0,
                "fire": random.random() < 0.05,
            }))
            await asyncio.sleep(1 / 30)

async def main():
    await asyncio.gather(*(bot(i) for i in range(N_BOTS)))

asyncio.run(main())
```

---

## 8. Rủi ro và cách giảm

| Rủi ro | Hậu quả | Cách giảm |
|---|---|---|
| Camera xuyên tường ở góc hẹp | Nhìn thấy bên ngoài map | Raycast bằng collider đơn giản, thêm khoảng đệm, test ở các góc hẹp |
| Camera nhìn qua được nhưng nòng súng bị chắn | Đạn trúng tường dù tâm ngắm thấy kẻ địch | Raycast thêm từ nòng súng (giai đoạn 4) |
| Lợi thế TPP khi nhìn qua góc tường | Mất cân bằng | Cấu hình chế độ theo phòng |
| Server tin vị trí camera từ client | Cheat nhìn xuyên tường, bắn từ vị trí giả | Server tự dựng vị trí mắt từ vị trí nhân vật |
| Hiệu năng giảm do raycast mỗi frame | FPS thấp | Dùng collider đơn giản, chỉ raycast khi camera hoặc pivot thay đổi |
| Chóng mặt do camera giật | Người chơi khó chịu | Damping, tùy chọn FOV và độ mượt |
| Chuyển FPP/TPP gây giật | Trải nghiệm kém | Lerp tay đòn thay vì cắt đột ngột |

---

## 9. Tiêu chí hoàn thành

- [ ] TPP và FPP chuyển đổi mượt, không mất tâm ngắm
- [ ] Camera không xuyên tường ở các map hiện có
- [ ] Bắn trúng đúng chỗ người chơi ngắm, kể cả sát tường
- [ ] Server từ chối input giả mạo vị trí hoặc hướng bắn
- [ ] FPS giữ ổn định với số người chơi tối đa (đo bằng bot Python)
- [ ] Có thể cấu hình chế độ theo phòng

---

## 10. Câu hỏi còn mở

1. Client đang render bằng gì (Three.js, Babylon.js, Canvas 2D...)?
2. Map đã có collider sẵn chưa, và định dạng thế nào?
3. Nhân vật đã có model và animation (chạy, đứng, ngắm) chưa?
4. Server hiện tính hit hay đang để client tự tính?
5. Muốn hỗ trợ cả FPP và TPP trong cùng phòng, hay tách theo phòng?
