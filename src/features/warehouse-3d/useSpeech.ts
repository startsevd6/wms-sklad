import { useCallback, useEffect, useRef, useState } from 'react'

export function useSpeech() {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window
  const [speaking, setSpeaking] = useState(false)
  const [hasRuVoice, setHasRuVoice] = useState(true)

  const tokenRef = useRef(0)
  // 1. Храним ссылки на utterance в ref, чтобы сборщик мусора (GC) не удалил их во время речи
  const utterancesRef = useRef<SpeechSynthesisUtterance[]>([])
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!supported) return
    const synth = window.speechSynthesis
    const update = () => {
      const voices = synth.getVoices()
      setHasRuVoice(voices.length === 0 || voices.some((v) => v.lang.toLowerCase().startsWith('ru')))
    }
    update()
    synth.addEventListener('voiceschanged', update)
    return () => {
      synth.removeEventListener('voiceschanged', update)
      if (timerRef.current) clearTimeout(timerRef.current)
      synth.cancel()
      utterancesRef.current = []
    }
  }, [supported])

  const stop = useCallback(() => {
    if (!supported) return
    tokenRef.current += 1
    if (timerRef.current) clearTimeout(timerRef.current)
    window.speechSynthesis.cancel()
    utterancesRef.current = []
    setSpeaking(false)
  }, [supported])

  const speak = useCallback(
      (lines: string[]) => {
        if (!supported) return
        const validLines = lines.map((l) => l.trim()).filter(Boolean)
        if (validLines.length === 0) return

        const synth = window.speechSynthesis
        const token = ++tokenRef.current
        if (timerRef.current) clearTimeout(timerRef.current)

        synth.cancel()
        utterancesRef.current = []

        timerRef.current = window.setTimeout(() => {
          if (tokenRef.current !== token) return
          if (synth.paused) synth.resume()

          const voices = synth.getVoices()
          const ruVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('ru'))

          // 1. В первую очередь ищем ЛОКАЛЬНЫЙ русский голос (Microsoft Irina / Pavel)
          const localRuVoice = ruVoices.find((v) => v.localService)
          // 2. Запасной вариант — любой другой русский (если локального нет)
          const fallbackRuVoice = ruVoices.find((v) => !v.localService)

          setSpeaking(true)

          const speakLine = (index: number, useFallbackVoice = false) => {
            if (tokenRef.current !== token || index >= validLines.length) {
              if (tokenRef.current === token) {
                utterancesRef.current = []
                setSpeaking(false)
              }
              return
            }

            const u = new SpeechSynthesisUtterance(validLines[index])
            u.lang = 'ru-RU'
            u.rate = 0.95

            const selectedVoice = useFallbackVoice ? fallbackRuVoice : (localRuVoice || fallbackRuVoice)
            if (selectedVoice) {
              u.voice = selectedVoice
            }

            utterancesRef.current.push(u)

            // Запускаем следующую фразу строго ПОСЛЕ окончания предыдущей
            u.onend = () => {
              speakLine(index + 1, useFallbackVoice)
            }

            u.onerror = (e) => {
              if (e.error === 'interrupted' || e.error === 'canceled') return

              // Если основной голос упал и мы ещё не пробовали запасной — пробуем запасной
              if (!useFallbackVoice && fallbackRuVoice && selectedVoice !== fallbackRuVoice) {
                console.warn(`Голос ${selectedVoice?.name} не сработал, переключаюсь на ${fallbackRuVoice.name}`)
                speakLine(index, true)
                return
              }

              console.error('SpeechSynthesis error:', e.error)
              if (tokenRef.current === token) {
                utterancesRef.current = []
                setSpeaking(false)
              }
            }

            synth.speak(u)
          }

          speakLine(0)
        }, 50)
      },
      [supported],
  )

  return { supported, speaking, hasRuVoice, speak, stop }
}
