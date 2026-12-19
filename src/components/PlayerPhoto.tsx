'use client'

import { useEffect, useState } from 'react'
import { headshotUrl, initials, resolveEspnId, type HeadshotIndex, type PlayerLookup } from '@/lib/headshots'

const SIZES = { xs: 20, sm: 24, md: 32, lg: 48, xl: 72 } as const

// One request per page load, shared by every photo on the page.
let indexPromise: Promise<HeadshotIndex> | null = null
function loadIndex(): Promise<HeadshotIndex> {
  indexPromise ??= Promise.resolve()
    .then(() => fetch('/api/headshots'))
    .then((res) => (res?.ok ? res.json() : { players: {} }))
    .then((data) => (data.players ?? {}) as HeadshotIndex)
    .catch(() => ({}))
  return indexPromise
}

function useEspnId(player: PlayerLookup & { espnId?: number | null }): number | null {
  const [index, setIndex] = useState<HeadshotIndex | null>(null)
  useEffect(() => {
    if (player.espnId) return
    let live = true
    loadIndex().then((i) => live && setIndex(i))
    return () => {
      live = false
    }
  }, [player.espnId])
  if (player.espnId) return player.espnId
  return index ? resolveEspnId(index, player) : null
}

/**
 * A player's headshot in a circle. Decorative: the name is always beside it, so
 * it has no alt text. Pass `espnId` when known; otherwise the player is found by
 * name, team and position. With no photo, the player's initials.
 */
export function PlayerPhoto({
  player,
  size = 'md',
  className = '',
}: {
  player: PlayerLookup & { espnId?: number | null }
  size?: keyof typeof SIZES
  className?: string
}) {
  const px = SIZES[size]
  const espnId = useEspnId(player)
  const src = espnId ? headshotUrl(espnId, px) : null
  const [failed, setFailed] = useState<string | null>(null)
  const box = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-raised ring-1 ring-line ${className}`
  const style = { width: px, height: px }
  if (!src || failed === src) {
    const text = initials(player.name)
    return (
      <span aria-hidden className={`${box} text-xs font-semibold text-fg-muted`} style={style}>
        {size === 'sm' || size === 'xs' ? text[0] : text}
      </span>
    )
  }
  return (
    <span aria-hidden className={box} style={style}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small remote headshots; next/image would proxy each one through the server */}
      <img src={src} alt="" width={px} height={px} loading="lazy" decoding="async" className="size-full object-cover object-top" onError={() => setFailed(src)} />
    </span>
  )
}
