import { useSyncExternalStore } from "react";
import { TTS_TEXT_MAX, type TtsLang } from "@famtable/shared";
import { api, errorMessage } from "@/lib/api";
import { splitSentences } from "@/lib/sentences";
import { keepAwake } from "@/lib/wakeLock";

/**
 * 글 읽어 주기. 앱 전체에서 소리는 한 번에 하나만 낸다: 다른 글을 읽기 시작하면 앞의 것은 멈춘다.
 * 소리는 서버가 Fish Audio 로 만든 MP3 다 (같은 글은 서버가 두었던 것을 준다).
 * 글은 문장으로 나눠 한 문장씩 소리를 받아 이어서 튼다. 그래서 지금 어느 문장을 읽는지(part)를 정확히 알고,
 * 긴 글도 첫 문장의 소리만 오면 바로 읽기 시작한다.
 */
export interface SpeechState {
  /** 지금 읽고 있거나 준비하는 글. 없으면 null */
  text: string | null;
  phase: "idle" | "loading" | "playing";
  /** 지금 읽는 문장이 몇 번째인지 (splitSentences(text) 의 순번, 0부터). 소리가 나기 전에는 -1 */
  part: number;
  /** 이어 읽기(speakAll)에서 지금 읽는 글이 몇 번째인지 (0부터). 소리가 나기 전이나 이어 읽기가 아니면 -1 */
  item: number;
  error: string | null;
  /** 읽지 못한 글 (error 가 있을 때). 그 글의 듣기 단추 옆에 까닭을 보여 주는 데 쓴다 */
  failed: string | null;
}

/** 길이 0 인 WAV. 누른 그 순간에 이것을 틀어 두면, 소리를 받아 온 뒤(누른 지 한참 뒤)에도 재생이 막히지 않는다 */
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
/** 받아 둔 소리의 수 (문장 → 소리 주소) */
const KEEP = 120;

const IDLE: SpeechState = { text: null, phase: "idle", part: -1, item: -1, error: null, failed: null };
let state: SpeechState = IDLE;
const listeners = new Set<() => void>();
let audio: HTMLAudioElement | null = null;
/** 읽기를 시작하거나 멈출 때마다 오른다. 늦게 도착한 앞의 소리를 버리는 데 쓴다 */
let turn = 0;
/** 지금 트는 문장이 끝나기를 기다리는 쪽을 깨운다 (다 읽었거나, 멈췄거나, 재생하지 못했거나) */
let onEnd: ((err?: Error) => void) | null = null;
/** 문장 → 소리 주소. 받는 중인 것도 넣어 두어 같은 문장을 두 번 요청하지 않는다 */
const urls = new Map<string, Promise<string>>();

function set(next: SpeechState) {
  state = next;
  // 읽어 주는 동안에는 화면이 저절로 꺼지지 않게 한다 (꺼지면 휴대폰이 소리도 멈춘다)
  keepAwake("speech", next.phase !== "idle");
  listeners.forEach((fn) => fn());
}

function player(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio();
    audio.addEventListener("ended", () => onEnd?.());
    audio.addEventListener("error", () => onEnd?.(new Error("소리를 재생하지 못했습니다")));
  }
  return audio;
}

/** 한 문장의 소리 주소. 받아 둔 것이 있으면 그것을 준다. lang 은 그 문장의 언어 (같은 글도 언어가 다르면 다른 소리다) */
function sound(sentence: string, lang: TtsLang = "ko"): Promise<string> {
  const name = lang === "ko" ? sentence : `${lang}\n${sentence}`;
  const had = urls.get(name);
  if (had) {
    // 방금 쓴 것을 맨 뒤로 (오래 쓰지 않은 것부터 버리므로)
    urls.delete(name);
    urls.set(name, had);
    return had;
  }
  const url = api.voice.tts(sentence, lang).then((blob) => URL.createObjectURL(blob));
  urls.set(name, url);
  url.catch(() => {
    if (urls.get(name) === url) urls.delete(name);
  });
  if (urls.size > KEEP) {
    const [oldest, old] = urls.entries().next().value as [string, Promise<string>];
    urls.delete(oldest);
    void old.then(
      (u) => URL.revokeObjectURL(u),
      () => {},
    );
  }
  return url;
}

/** 읽던 것을 멈추고 새 차례의 번호를 돌려준다 */
function interrupt(): number {
  turn++;
  audio?.pause();
  onEnd?.();
  return turn;
}

/**
 * 곧 소리를 낼 것임을 브라우저에 알린다. 반드시 누름(클릭·탭)을 처리하는 그 자리에서 부른다.
 * 휴대폰 브라우저는 누름 없이 시작한 소리를 막는데, 한 번 이렇게 틀어 둔 재생기는 그 뒤로도 쓸 수 있다
 */
export function unlockSpeech(): void {
  const a = player();
  if (state.phase !== "idle") return;
  a.src = SILENCE;
  void a.play().catch(() => {});
}

export function stopSpeaking(): void {
  interrupt();
  if (state.phase !== "idle" || state.error) set(IDLE);
}

/** 소리 내어 읽는 한 도막: 문장 하나와, 그것이 몇 번째 글의 몇 번째 문장인지 */
interface Unit {
  /** 이미 만들어 둔 소리의 주소. 있으면 글을 서버에 보내 소리를 만들지 않고 이것을 튼다 */
  url?: string;
  /** 읽는 빠르기 (1 이 본디 빠르기). 없으면 1 */
  rate?: number;
  /** 문장의 언어. 없으면 한국어 */
  lang?: TtsLang;
  sentence: string;
  item: number;
  part: number;
}

/** 어떻게 끝났는가. done: 끝까지 읽었다 / stopped: 멈췄거나 다른 것을 읽기 시작했다 / failed: 읽지 못했다 (까닭은 상태의 error) */
export type SpeakResult = "done" | "stopped" | "failed";

/** 글을 읽어 준다. 읽고 있던 것은 멈춘다. lang 은 글의 언어 (주지 않으면 한국어) */
export async function speak(raw: string, lang: TtsLang = "ko"): Promise<void> {
  const text = raw.trim().slice(0, TTS_TEXT_MAX);
  if (!text) return;
  await play(
    text,
    splitSentences(text).map((sentence, part) => ({ sentence, lang, item: -1, part })),
  );
}

/**
 * 여러 글을 from 번째부터 차례로 이어 읽는다 (책 번역: 문장마다의 번역). 읽고 있던 것은 멈춘다.
 * 읽는 동안 상태의 text 는 key, item 은 지금 읽는 글의 순번이다.
 */
export function speakAll(key: string, texts: string[], from = 0): Promise<SpeakResult> {
  const units: Unit[] = [];
  texts.forEach((raw, item) => {
    if (item < from) return;
    splitSentences(raw.trim().slice(0, TTS_TEXT_MAX)).forEach((sentence, part) => units.push({ sentence, item, part }));
  });
  if (units.length === 0) return Promise.resolve("done");
  return play(key, units);
}

/**
 * 이미 만들어 둔 소리(주소)를 튼다 (책읽기: 준비해 둔 문장의 소리). 읽고 있던 것은 멈춘다.
 * 같은 재생기를 쓰므로, 누름을 처리하는 자리에서 unlockSpeech 를 불러 두었으면 그 뒤로는 누름 없이도 튼다
 */
export function playAudio(key: string, url: string, rate = 1): Promise<SpeakResult> {
  return play(key, [{ url, rate, sentence: key, item: -1, part: 0 }]);
}

/**
 * 지금 틀고 있는 소리의 빠르기를 바로 바꾼다 (책읽기의 빠르기 단추). key 는 playAudio 에 준 것:
 * 그 소리를 틀고 있을 때만 바꾼다 (다른 것을 읽어 주는 중이면 건드리지 않는다)
 */
export function setAudioRate(key: string, rate: number): void {
  if (audio && state.text === key && state.phase !== "idle") {
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  }
}

async function play(text: string, parts: Unit[]): Promise<SpeakResult> {
  const mine = interrupt();
  const a = player();
  set({ text, phase: "loading", part: -1, item: -1, error: null, failed: null });
  try {
    for (let i = 0; i < parts.length; i++) {
      const url = parts[i]!.url ?? (await sound(parts[i]!.sentence, parts[i]!.lang));
      // 받아 오는 사이에 멈췄거나 다른 글을 읽기 시작했다
      if (mine !== turn) return "stopped";
      // 이 문장을 읽는 동안 다음 문장의 소리를 받아 둔다 (문장 사이가 끊기지 않게)
      if (i + 1 < parts.length && !parts[i + 1]!.url)
        void sound(parts[i + 1]!.sentence, parts[i + 1]!.lang).catch(() => {});
      a.src = url;
      // 빠르기는 소리마다 정한다 (주소를 바꾸면 기본 빠르기로 돌아가므로 기본 빠르기도 함께 둔다). 음높이는 그대로 둔다
      a.defaultPlaybackRate = parts[i]!.rate ?? 1;
      a.playbackRate = parts[i]!.rate ?? 1;
      a.preservesPitch = true;
      const ended = new Promise<void>((resolve, reject) => {
        onEnd = (err) => {
          onEnd = null;
          if (err) reject(err);
          else resolve();
        };
      });
      // 재생을 시작하지 못하면 아래 play() 가 알려 준다 (이쪽의 실패는 따로 다루지 않는다)
      ended.catch(() => {});
      await a.play();
      if (mine !== turn) return "stopped";
      set({ text, phase: "playing", part: parts[i]!.part, item: parts[i]!.item, error: null, failed: null });
      await ended;
      if (mine !== turn) return "stopped";
    }
    set(IDLE);
    return "done";
  } catch (err) {
    if (mine !== turn) return "stopped";
    onEnd = null;
    const blocked = err instanceof DOMException && err.name === "NotAllowedError";
    set({
      ...IDLE,
      error: blocked ? "브라우저가 소리 재생을 막았습니다. 듣기 단추를 눌러 주세요" : errorMessage(err),
      failed: text,
    });
    return "failed";
  }
}

/** 같은 글을 읽고 있으면 멈추고, 아니면 읽는다 (듣기 단추) */
export function toggleSpeak(text: string, lang: TtsLang = "ko"): void {
  if (state.text === text.trim().slice(0, TTS_TEXT_MAX) && state.phase !== "idle") {
    stopSpeaking();
    return;
  }
  unlockSpeech();
  void speak(text, lang);
}

export function useSpeech(): SpeechState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
  );
}
