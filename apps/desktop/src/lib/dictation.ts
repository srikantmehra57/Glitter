/** Browser speech recognition, where the platform offers one. */

type RecognitionAlternative = { transcript: string };
type RecognitionResult = { isFinal: boolean; [index: number]: RecognitionAlternative };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };

export type Dictation = {
  start: () => void;
  stop: () => void;
  onResult: ((transcript: string) => void) | null;
  onEnd: (() => void) | null;
  onError: ((kind: string) => void) | null;
};

type RecognitionConstructor = new () => {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function recognitionConstructor(): RecognitionConstructor | undefined {
  const scope = globalThis as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/** Whether this webview can dictate. Without it the composer simply shows no voice button. */
export const dictationSupported = (): boolean => recognitionConstructor() !== undefined;

export function createDictation(): Dictation | null {
  const Ctor = recognitionConstructor();
  if (!Ctor) return null;
  const recognition = new Ctor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = globalThis.navigator?.language ?? "en-US";
  const dictation: Dictation = { start: () => recognition.start(), stop: () => recognition.stop(), onResult: null, onEnd: null, onError: null };
  recognition.onresult = (event) => {
    let transcript = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (result?.isFinal) transcript += result[0]?.transcript ?? "";
    }
    if (transcript.trim()) dictation.onResult?.(transcript);
  };
  recognition.onend = () => dictation.onEnd?.();
  recognition.onerror = (event) => dictation.onError?.(event.error ?? "error");
  return dictation;
}
