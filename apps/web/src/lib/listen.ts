/**
 * 마이크로 소리 내어 읽는 것을 듣는다 (책읽기).
 *
 * 녹음기(MediaRecorder, lib/recorder.ts)와 달리 소리의 날것(PCM)을 받아, 말이 시작되고 끝나는 곳을 스스로 찾는다:
 *  - once: 말 한 번을 듣는다. 말이 시작된 뒤 조용해지면 거기까지를 내놓는다 (따라 읽기)
 *  - stream: 이어서 듣는다. 숨을 쉬느라 쉴 때마다 그때까지의 도막을 내놓고 계속 듣는다 (일반 읽기)
 * 내놓는 것은 16kHz 한 채널 WAV 다 (작고, 어느 브라우저에서나 같은 꼴이다).
 *
 * 마이크는 들을 때마다 잡고, 다 들으면 놓는다: 휴대폰(iOS)은 마이크를 잡고 있는 동안 스피커 소리를 작게 내기 때문에,
 * 읽어 주는 동안에는 놓아 두어야 한다. 마이크는 https 로 접속했을 때만 쓸 수 있다.
 */

/** 받아 적기에 보내는 소리의 표본 수 (초당) */
const RATE = 16_000;
/** 한 번에 받는 소리의 길이 (표본 수) */
const FRAME = 2048;
/** 이보다 작은 소리는 말로 치지 않는다 (둘레의 소음은 그때그때 재서 더 높게 잡는다) */
const FLOOR = 0.012;

export interface Mic {
  /** "띵동": 이제 읽으라는 소리 */
  ding(): Promise<void>;
  /** "딩": 맞았다는 짧은 소리 */
  chime(): Promise<void>;
  /** "딩동": 잘 읽었다는, 올라가는 두 음 */
  cheer(): Promise<void>;
  /** "삐": 틀렸다는 낮은 소리 */
  buzz(): Promise<void>;
  /**
   * 말 한 번을 듣는다. waitMs 안에 말이 시작되지 않으면 null, 말이 시작되면 조용해질 때(또는 maxMs)까지 듣는다.
   * 듣는 중에 cancel 을 부르면 null
   */
  once(options?: { waitMs?: number; maxMs?: number }): Promise<Blob | null>;
  /** 이어서 듣는다: 쉴 때마다 그때까지의 도막을 onSegment 로 내놓는다. 돌려주는 함수를 부르면 마지막 도막까지 내놓고 그친다 */
  stream(onSegment: (wav: Blob) => void): Promise<() => void>;
  /** 듣고 있던 것을 그만둔다 */
  cancel(): void;
  /** 지금 들리는 소리의 크기 (0~1). 듣고 있지 않으면 0 */
  level(): number;
  /** 다 썼다: 마이크와 소리 장치를 놓는다 */
  close(): void;
}

export function micSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia &&
    (typeof AudioContext !== "undefined" || "webkitAudioContext" in window)
  );
}

/** 소리의 날것을 16kHz WAV 로 */
function toWav(frames: Float32Array[], sampleRate: number): Blob {
  const length = frames.reduce((sum, f) => sum + f.length, 0);
  const all = new Float32Array(length);
  let at = 0;
  for (const f of frames) {
    all.set(f, at);
    at += f.length;
  }
  // 표본 수를 줄인다 (여러 표본의 평균을 하나로)
  const step = sampleRate / RATE;
  const count = Math.floor(length / step);
  const view = new DataView(new ArrayBuffer(44 + count * 2));
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const from = Math.floor(i * step);
    const to = Math.min(length, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j++) sum += all[j]!;
    const sample = Math.max(-1, Math.min(1, to > from ? sum / (to - from) : 0));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([view], { type: "audio/wav" });
}

/** 마이크를 쓸 준비를 한다. 반드시 누름(클릭·탭)을 처리하는 자리에서 부른다 (소리 장치를 깨우려면 누름이 있어야 한다) */
export async function openMic(): Promise<Mic> {
  const Ctx: typeof AudioContext =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  await ctx.resume().catch(() => {});
  let level = 0;
  /** 지금 듣고 있는 것을 그치게 한다 */
  let release: (() => void) | null = null;

  /** 마이크를 잡아 소리가 올 때마다 onFrame 을 부른다. 돌려주는 함수가 마이크를 놓는다 */
  async function capture(
    onFrame: (frame: Float32Array, rms: number, ms: number) => void,
  ): Promise<() => void> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      throw new Error("마이크를 쓸 수 없습니다. 브라우저에서 마이크 권한을 허용해 주세요");
    }
    await ctx.resume().catch(() => {});
    const source = ctx.createMediaStreamSource(stream);
    const node = ctx.createScriptProcessor(FRAME, 1, 1);
    // 마이크의 소리가 스피커로 나가지 않게 소리를 0 으로 해서 잇는다 (이어 두어야 소리가 흘러온다)
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const ms = (FRAME / ctx.sampleRate) * 1000;
    node.onaudioprocess = (e) => {
      const frame = new Float32Array(e.inputBuffer.getChannelData(0));
      let sum = 0;
      for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
      const rms = Math.sqrt(sum / frame.length);
      level = Math.min(1, rms * 8);
      onFrame(frame, rms, ms);
    };
    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
    return () => {
      node.onaudioprocess = null;
      source.disconnect();
      node.disconnect();
      mute.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      level = 0;
    };
  }

  /** 말인지 가리는 것: 둘레의 소음을 재 두고, 그보다 뚜렷이 큰 소리를 말로 본다 */
  function detector() {
    let noise = FLOOR;
    return (rms: number, speaking: boolean): boolean => {
      const loud = rms > Math.max(FLOOR, noise * 3);
      // 말하지 않는 동안의 소리로 소음의 크기를 천천히 고친다
      if (!loud && !speaking) noise = noise * 0.95 + rms * 0.05;
      return loud;
    };
  }

  /** 음을 하나 낸다 */
  function tone(
    frequency: number,
    at: number,
    seconds: number,
    type: OscillatorType = "sine",
    peak = 0.25,
  ) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(at);
    osc.stop(at + seconds + 0.02);
  }
  const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

  return {
    async ding() {
      await ctx.resume().catch(() => {});
      tone(880, ctx.currentTime, 0.18);
      tone(660, ctx.currentTime + 0.16, 0.3);
      await wait(480);
    },
    async chime() {
      await ctx.resume().catch(() => {});
      tone(1320, ctx.currentTime, 0.22);
      await wait(240);
    },
    async cheer() {
      await ctx.resume().catch(() => {});
      tone(784, ctx.currentTime, 0.2);
      tone(1047, ctx.currentTime + 0.17, 0.4);
      await wait(560);
    },
    async buzz() {
      await ctx.resume().catch(() => {});
      // 네모난 물결의 낮은 음: 거친 "삐" 소리가 난다 (귀에 세게 들려 조금 작게 낸다)
      tone(150, ctx.currentTime, 0.4, "square", 0.12);
      await wait(420);
    },

    async once({ waitMs = 6000, maxMs = 20_000 } = {}) {
      release?.();
      return new Promise<Blob | null>((resolve, reject) => {
        const loud = detector();
        /** 말이 시작되기 바로 앞의 소리 (첫소리가 잘리지 않게 조금 붙인다) */
        let lead: Float32Array[] = [];
        let frames: Float32Array[] = [];
        let speaking = false;
        let elapsed = 0;
        let quiet = 0;
        let voiced = 0;
        let stop: (() => void) | null = null;
        const finish = (result: Blob | null) => {
          stop?.();
          stop = null;
          if (release === cancel) release = null;
          resolve(result);
        };
        const cancel = () => finish(null);
        release = cancel;
        capture((frame, rms, ms) => {
          elapsed += ms;
          const isLoud = loud(rms, speaking);
          if (!speaking) {
            lead.push(frame);
            if (lead.length > 6) lead.shift();
            voiced = isLoud ? voiced + ms : 0;
            // 잠깐의 딸깍 소리가 아니라 이어지는 소리일 때 말이 시작된 것으로 본다
            if (voiced >= 2 * ms) {
              speaking = true;
              frames = lead;
              lead = [];
              elapsed = 0;
            } else if (elapsed > waitMs) finish(null);
            return;
          }
          frames.push(frame);
          quiet = isLoud ? 0 : quiet + ms;
          // 말이 끝났다 (0.9초 조용했다) 또는 너무 길다
          if (quiet > 900 || elapsed > maxMs) finish(toWav(frames, ctx.sampleRate));
        }).then(
          (off) => {
            // 마이크를 잡는 사이에 그만두었으면 바로 놓는다
            if (release !== cancel) off();
            else stop = off;
          },
          (err: unknown) => {
            if (release === cancel) release = null;
            reject(err);
          },
        );
      });
    },

    async stream(onSegment) {
      release?.();
      const loud = detector();
      let lead: Float32Array[] = [];
      let frames: Float32Array[] = [];
      let speaking = false;
      let quiet = 0;
      let voiced = 0;
      let length = 0;
      /** 그 도막에서 말이 들린 시간 (너무 짧은 것은 기침이나 책장 넘기는 소리다) */
      let spoken = 0;
      const emit = () => {
        if (speaking && spoken >= 300) onSegment(toWav(frames, ctx.sampleRate));
        frames = [];
        speaking = false;
        quiet = 0;
        length = 0;
        spoken = 0;
      };
      const off = await capture((frame, rms, ms) => {
        const isLoud = loud(rms, speaking);
        if (!speaking) {
          lead.push(frame);
          if (lead.length > 6) lead.shift();
          voiced = isLoud ? voiced + ms : 0;
          if (voiced >= 2 * ms) {
            speaking = true;
            frames = lead;
            lead = [];
            spoken = voiced;
          }
          return;
        }
        frames.push(frame);
        length += ms;
        if (isLoud) spoken += ms;
        quiet = isLoud ? 0 : quiet + ms;
        // 쉬었다 (0.7초 조용했다): 거기까지를 내놓는다. 쉬지 않고 오래 읽으면 12초에서 끊는다
        if (quiet > 700 || length > 12_000) emit();
      });
      const stop = () => {
        emit();
        off();
        if (release === stop) release = null;
      };
      release = stop;
      return stop;
    },

    cancel() {
      release?.();
    },
    level: () => level,
    close() {
      release?.();
      void ctx.close().catch(() => {});
    },
  };
}
