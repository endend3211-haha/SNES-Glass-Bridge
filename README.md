# SNES Glass Bridge (`v0.5.6`)

Play classic Super Nintendo (SNES) games on **MemoMind Smart Glasses** (`600×350 GRAY_4`) via your smartphone.  
MemoMind 스마트 글라스에서 클래식 슈퍼 패미컴(SNES) 게임을 실시간으로 플레이할 수 있는 휴대폰 플러그인입니다.

![Landscape SNES Gamepad](docs/pad_screenshot.png)

---

## Key Features / 주요 기능

- **Landscape-Locked Premium SNES Gamepad**: Zero-scroll horizontal controller with recessed D-Pad, 4-color glossy ABXY, metallic L/R shoulders, slanted SELECT/START, glass connection LED, and one-tap **ROM** / **Settings** buttons.
- **High-FPS LZ4 Streaming (`20+ FPS`)**: Double-buffered Dirty-Rect partial updates, 4-level ultra compression (`Ultra Fast`), and optional 1KB/2KB CBR band slicing with zero ghosting.
- **Centered 4:3 Full Display & Live Brightness**: Defaults to sharp `4:3 Full 1×1 (448×336)` with live `10%–100%` brightness control (default `55%`).
- **Smooth 32kHz Audio**: Full 60Hz CPU/APU timing, `AudioWorklet` 60ms jitter prebuffer, volume slider, mute toggle, and 440Hz test tone.
- **Multi-Input & Auto SRAM**: Supports multi-touch, physical keyboard, and USB/Bluetooth gamepads; auto-saves SRAM every 5 seconds and on exit.

---

## Settings Overlay / 설정 화면

![Landscape 2-Column Settings Overlay](docs/settings_screenshot.png)

---

## Downloads & Documentation / 다운로드 및 매뉴얼

| Item | File |
| --- | --- |
| **MemoMind Plugin Package (ROM-free, ~130KB)** | [`dist/snes-glass-0.5.6.mmpkg`](dist/snes-glass-0.5.6.mmpkg) |
| **User Manual (English PDF)** | [`docs/SNES-Glass-Bridge-0.5.6-Manual-EN.pdf`](docs/SNES-Glass-Bridge-0.5.6-Manual-EN.pdf) |
| **사용 설명서 (Korean PDF)** | [`docs/SNES-Glass-Bridge-0.5.6-Manual-KO.pdf`](docs/SNES-Glass-Bridge-0.5.6-Manual-KO.pdf) |
| **Plugin Intro Video (720p H.264 MP4)** | [`media/SNES-Glass-Bridge-0.5.6-Intro.mp4`](media/SNES-Glass-Bridge-0.5.6-Intro.mp4) |

---

## Quick Start / 빠른 시작

1. Install [`dist/snes-glass-0.5.6.mmpkg`](dist/snes-glass-0.5.6.mmpkg) in the MemoMind mobile app.
2. Approve required permissions (`display`, `storage`, `files.user-selected`, `device.info`, `audio.playback`).
3. Tap **ROM** on the top center of the gamepad and select your legally owned `.sfc` or `.smc` ROM file.
4. Tap **Settings** anytime to adjust display scale, quality mode, brightness, volume, or save SRAM manually.

> **Notice:** No commercial game ROMs are included in this repository or `.mmpkg` package. Please use only your own legally backed-up `.sfc`/`.smc` files.

---

## Repository Structure

```text
SNES-Glass-Bridge/
├── src/                  # PhoneSDK Web plugin source (v0.5.6)
├── dist/                 # Ready-to-install ROM-free .mmpkg package
├── docs/                 # Korean & English PDF manuals + UI screenshots
└── media/                # 720p H.264 plugin intro video (MP4)
```
