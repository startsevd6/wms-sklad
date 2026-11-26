import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Хук над window.speechSynthesis.
 * - Каждая фраза — отдельный utterance: длинные реплики в Chrome могут обрываться.
 * - Голоса в браузере подгружаются асинхронно, поэтому слушаем voiceschanged.
 * - tokenRef защищает от «запоздавших» колбэков: после cancel() старые utterance
 *   могут вызвать onend/onerror уже после старта новой озвучки.
 */
export function useSpeech() {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window
  const [speaking, setSpeaking] = useState(false)
  const [hasRuVoice, setHasRuVoice] = useState(true)
  const tokenRef = useRef(0)

  useEffect(() => {
    if (!supported) return
    const synth = window.speechSynthesis
    const update = () => {
      const voices = synth.getVoices()
      // Пока список пуст, считаем, что голос есть: браузер ещё не загрузил список.
      setHasRuVoice(voices.length === 0 || voices.some((v) => v.lang.toLowerCase().startsWith('ru')))
    }
    update()
    synth.addEventListener('voiceschanged', update)
    return () => {
      synth.removeEventListener('voiceschanged', update)
      synth.cancel()
    }
  }, [supported])

  const stop = useCallback(() => {
    if (!supported) return
    tokenRef.current += 1
    window.speechSynthesis.cancel()
    setSpeaking(false)
  }, [supported])

  const speak = useCallback(
    (lines: string[]) => {
      if (!supported || lines.length === 0) return
      const synth = window.speechSynthesis
      const token = ++tokenRef.current
      synth.cancel()

      const ruVoice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith('ru'))
      setSpeaking(true)

      lines.forEach((line, i) => {
        const u = new SpeechSynthesisUtterance(line)
        u.lang = 'ru-RU'
        u.rate = 0.95
        if (ruVoice) u.voice = ruVoice
        const finish = () => {
          if (tokenRef.current === token && (i === lines.length - 1 || !synth.speaking)) {
            setSpeaking(false)
          }
        }
        if (i === lines.length - 1) u.onend = finish
        u.onerror = () => {
          if (tokenRef.current === token) setSpeaking(false)
        }
        synth.speak(u)
      })
    },
    [supported],
  )

  return { supported, speaking, hasRuVoice, speak, stop }
}
