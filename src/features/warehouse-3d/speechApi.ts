/** Safely access browser speech APIs, which can be absent or blocked by the browser. */
export function readSpeechSynthesis(browser: Pick<Window, 'speechSynthesis'> | undefined): SpeechSynthesis | null {
  try {
    const synth = browser?.speechSynthesis;
    return synth && typeof synth.getVoices === 'function' && typeof synth.speak === 'function'
      && typeof synth.cancel === 'function' ? synth : null;
  } catch {
    return null;
  }
}

export function readVoices(synth: SpeechSynthesis): SpeechSynthesisVoice[] {
  try {
    return synth.getVoices();
  } catch {
    return [];
  }
}

export function cancelSpeech(synth: SpeechSynthesis): void {
  try {
    synth.cancel();
  } catch {
    // Speech can be disabled by browser settings or policy.
  }
}

export function resumeSpeech(synth: SpeechSynthesis): void {
  try {
    if (synth.paused) synth.resume();
  } catch {
    // Speech can be disabled by browser settings or policy.
  }
}

export function speakUtterance(synth: SpeechSynthesis, utterance: SpeechSynthesisUtterance): boolean {
  try {
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
