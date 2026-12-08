#!/usr/bin/env python3
"""
Generate authoritative, stadium-grade deep baritone FPS Elimination Announcer MP3s
using Python (edge-tts neural voice + numpy/scipy DSP mastering + ffmpeg MP3 encoding).
"""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import tempfile
import numpy as np
from scipy import signal

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT_DIR = os.path.join(ROOT, "sound", "medals")
SR = 44100

VOICE_SPECS = [
    {"key": "kill_first_blood", "text": "First Blood!", "tier": 2, "pitch": "-12Hz", "rate": "-6%"},
    {"key": "kill_1", "text": "Enemy Down!", "tier": 1, "pitch": "-10Hz", "rate": "-4%"},
    {"key": "kill_2", "text": "Double Kill!", "tier": 2, "pitch": "-12Hz", "rate": "-5%"},
    {"key": "kill_3", "text": "Triple Kill!", "tier": 3, "pitch": "-13Hz", "rate": "-6%"},
    {"key": "kill_4", "text": "Multi Kill!", "tier": 4, "pitch": "-14Hz", "rate": "-7%"},
    {"key": "kill_5", "text": "Ultra Kill!", "tier": 5, "pitch": "-15Hz", "rate": "-8%"},
    {"key": "kill_6", "text": "Monster Kill!", "tier": 6, "pitch": "-16Hz", "rate": "-9%"},
    {"key": "kill_ace", "text": "ACE! Team Wipe!", "tier": 7, "pitch": "-18Hz", "rate": "-10%"},
]


def ensure_edge_tts():
    try:
        import edge_tts  # type: ignore
        return edge_tts
    except ImportError:
        subprocess.run(
            ["python3", "-m", "pip", "install", "--user", "--quiet", "edge-tts"],
            check=False,
        )
        import edge_tts  # type: ignore
        return edge_tts


async def synth_tts_to_file(edge_tts_mod, text: str, pitch: str, rate: str, out_mp3: str) -> None:
    comm = edge_tts_mod.Communicate(
        text=text,
        voice="en-US-ChristopherNeural",
        rate=rate,
        pitch=pitch,
    )
    await comm.save(out_mp3)


def decode_to_mono_float(audio_path: str) -> np.ndarray:
    res = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            audio_path,
            "-ac",
            "1",
            "-ar",
            str(SR),
            "-f",
            "f32le",
            "pipe:1",
        ],
        capture_output=True,
        check=True,
    )
    pcm = np.frombuffer(res.stdout, dtype=np.float32).copy()
    if pcm.size == 0:
        raise RuntimeError(f"Empty decoded PCM from {audio_path}")
    # Trim leading/trailing silence smoothly
    nz = np.where(np.abs(pcm) > 0.008)[0]
    if nz.size > 0:
        start = max(0, int(nz[0]) - int(0.02 * SR))
        end = min(pcm.size, int(nz[-1]) + int(0.05 * SR))
        pcm = pcm[start:end]
    return pcm


def butter_filter(x: np.ndarray, btype: str, cutoff, order: int = 2) -> np.ndarray:
    sos = signal.butter(order, cutoff, btype=btype, fs=SR, output="sos")
    return signal.sosfilt(sos, x)


def build_combat_stinger(dur_samples: int, tier: int) -> np.ndarray:
    """Synthesize escalating cinematic impact + sub-bass + brass/lightning stinger in stereo."""
    t = np.arange(dur_samples, dtype=np.float64) / SR
    stinger = np.zeros((dur_samples, 2), dtype=np.float64)

    # 1. Sub-bass impact drop at t=0 (135Hz -> 42Hz)
    sub_freq = 42.0 + 95.0 * np.exp(-t * 24.0)
    sub_phase = 2.0 * np.pi * np.cumsum(sub_freq) / SR
    sub_env = np.exp(-t * (5.5 - 0.35 * min(tier, 7))) * (1.0 - np.exp(-t * 300.0))
    sub = np.sin(sub_phase) * sub_env * (0.24 + 0.03 * tier)
    stinger[:, 0] += sub
    stinger[:, 1] += sub

    # 2. Metallic / blade transient hit at t=0
    rng = np.random.default_rng(100 + tier)
    noise = rng.standard_normal(dur_samples)
    metallic = butter_filter(noise, "bandpass", [1800, 6500], order=2)
    met_env = np.exp(-t * 28.0)
    stinger[:, 0] += metallic * met_env * (0.14 + 0.015 * tier)
    stinger[:, 1] += np.roll(metallic, 17) * met_env * (0.14 + 0.015 * tier)

    # 3. Tier-escalating power chord / horn / lightning layer
    if tier >= 2:
        root = 110.0 if tier < 5 else 98.0
        intervals = [1.0, 1.5] if tier < 4 else [1.0, 1.5, 2.0] if tier < 7 else [1.0, 1.5, 2.0, 2.5]
        pad = np.zeros(dur_samples, dtype=np.float64)
        for mult in intervals:
            f0 = root * mult
            pad += np.sin(2.0 * np.pi * f0 * t) * 0.55 + np.sin(2.0 * np.pi * f0 * 2.0 * t) * 0.25
        pad = np.tanh(pad * (1.2 + 0.15 * tier))
        pad = butter_filter(pad, "lowpass", 1400 + 250 * tier, order=2)
        pad_env = (1.0 - np.exp(-t * 24.0)) * np.exp(-t * (2.6 - 0.16 * tier))
        stinger[:, 0] += pad * pad_env * 0.11
        stinger[:, 1] += np.roll(pad, 43) * pad_env * 0.11

    if tier >= 6:
        # High-voltage plasma / electric shimmer for Monster Kill (x6) & ACE
        zap_env = np.exp(-t * 4.2) * (0.5 + 0.5 * np.sin(2.0 * np.pi * 19.0 * t))
        zap = butter_filter(noise, "bandpass", [2800, 8200], order=2) * zap_env * 0.09
        stinger[:, 0] += zap
        stinger[:, 1] -= zap * 0.85

    return stinger


def master_voice_stereo(mono_voice: np.ndarray, tier: int) -> np.ndarray:
    """Apply deep baritone chest warmth, saturation, stereo arena reverb, and combat stinger."""
    voice = mono_voice.astype(np.float64)
    voice /= max(1e-6, np.max(np.abs(voice)))

    # Chest-weight sub-harmonic enhancement + vocal clarity
    chest = butter_filter(voice, "lowpass", 240.0, order=2)
    presence = butter_filter(voice, "bandpass", [2200.0, 5200.0], order=2)
    thick = voice + chest * (0.42 + 0.04 * tier) + presence * 0.28
    thick = np.tanh(thick * (1.35 + 0.06 * tier))

    # Pad tail for reverb + stinger decay
    tail_sec = 0.36 + 0.055 * tier
    lead_pad = int(0.055 * SR)
    total_len = lead_pad + thick.size + int(tail_sec * SR)
    dry = np.zeros(total_len, dtype=np.float64)
    dry[lead_pad : lead_pad + thick.size] = thick * 0.88

    # Multi-tap stereo stadium reverb
    taps_l = [(0.021, 0.30), (0.047, 0.22), (0.089, 0.15), (0.145, 0.10), (0.220, 0.06)]
    taps_r = [(0.027, 0.30), (0.056, 0.21), (0.103, 0.14), (0.168, 0.09), (0.245, 0.055)]
    wet_l = np.zeros(total_len, dtype=np.float64)
    wet_r = np.zeros(total_len, dtype=np.float64)
    reverb_gain = 0.38 + 0.045 * tier
    for d_s, g in taps_l:
        idx = int(d_s * SR)
        if idx < total_len:
            wet_l[idx:] += dry[: total_len - idx] * g * reverb_gain
    for d_s, g in taps_r:
        idx = int(d_s * SR)
        if idx < total_len:
            wet_r[idx:] += dry[: total_len - idx] * g * reverb_gain

    wet_l = butter_filter(wet_l, "lowpass", 4200.0, order=2)
    wet_r = butter_filter(wet_r, "lowpass", 4200.0, order=2)

    stereo = np.column_stack([dry + wet_l, dry + wet_r])
    stereo += build_combat_stinger(total_len, tier)

    # Smooth fade-out on final 35ms & normalize to -1.0 dBFS
    fade_n = min(total_len, int(0.035 * SR))
    stereo[-fade_n:, :] *= np.linspace(1.0, 0.0, fade_n)[:, None]
    peak = np.max(np.abs(stereo))
    if peak > 1e-6:
        stereo *= 0.891 / peak  # -1 dBFS
    return np.clip(stereo, -1.0, 1.0).astype(np.float32)


def encode_stereo_mp3(stereo_f32: np.ndarray, out_mp3: str) -> None:
    raw_bytes = stereo_f32.tobytes()
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-f",
            "f32le",
            "-ar",
            str(SR),
            "-ac",
            "2",
            "-i",
            "pipe:0",
            "-codec:a",
            "libmp3lame",
            "-b:a",
            "128k",
            out_mp3,
        ],
        input=raw_bytes,
        check=True,
    )


async def generate_all() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    edge_tts_mod = ensure_edge_tts()

    with tempfile.TemporaryDirectory() as tmpdir:
        for spec in VOICE_SPECS:
            raw_mp3 = os.path.join(tmpdir, f"{spec['key']}_raw.mp3")
            out_mp3 = os.path.join(OUT_DIR, f"{spec['key']}.mp3")
            try:
                await synth_tts_to_file(edge_tts_mod, spec["text"], spec["pitch"], spec["rate"], raw_mp3)
                mono = decode_to_mono_float(raw_mp3)
            except Exception as exc:
                # Offline fallback via espeak-ng if edge-tts endpoint is unreachable
                wav_fb = os.path.join(tmpdir, f"{spec['key']}_fb.wav")
                subprocess.run(
                    ["espeak-ng", "-v", "en-us+m3", "-p", "24", "-s", "142", "-w", wav_fb, spec["text"]],
                    check=True,
                )
                mono = decode_to_mono_float(wav_fb)
                print(f"[gen_kill_voices] fallback espeak-ng for {spec['key']}: {exc}")

            mastered = master_voice_stereo(mono, spec["tier"])
            encode_stereo_mp3(mastered, out_mp3)
            print(
                f"[gen_kill_voices] {spec['key']}.mp3 -> '{spec['text']}' "
                f"({len(mastered) / SR:.2f}s, {os.path.getsize(out_mp3) / 1024:.1f} KB)"
            )


if __name__ == "__main__":
    asyncio.run(generate_all())

