import { useEffect, useState } from 'react'

// Loads data and, if refreshMs is set, reloads it on a timer so the page stays live.
export function useData<T>(load: () => Promise<T>, deps: unknown[], refreshMs?: number) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)
  useEffect(() => {
    let active = true
    setError('')
    load()
      .then((d) => {
        if (!active) return
        setData(d)
        setUpdatedAt(Date.now())
      })
      .catch((e: Error) => active && setError(e.message))
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, version])
  useEffect(() => {
    if (!refreshMs) return
    const timer = setInterval(() => setVersion((v) => v + 1), refreshMs)
    return () => clearInterval(timer)
  }, [refreshMs])
  return { data, error, updatedAt, reload: () => setVersion((v) => v + 1) }
}
