// @ts-nocheck
'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { PlayerPhoto } from '@/components/PlayerPhoto'

interface ScoringItem {
  statId: number
  points: number
  isReverseItem: boolean
}

interface ScoringSettings {
  scoringType: string
  scoringItems: ScoringItem[]
}

interface League {
  id: string
  name: string
  platform: string
  season: string
  teamCount: number
  settings?: {
    scoringSettings?: ScoringSettings
  }
}

interface Team {
  id: string
  name: string
  ownerName: string | null
  wins: number | null
  losses: number | null
  pointsFor: number | null
  pointsAgainst: number | null
}

interface RosterPlayer {
  id: number
  fullName: string
  primaryPosition: string | null
  position: string
  acquisitionType: string | null
  stats?: {
    gamesPlayed: number | null
    atBats: number | null
    runs: number | null
    hits: number | null
    doubles: number | null
    triples: number | null
    homeRuns: number | null
    rbi: number | null
    stolenBases: number | null
    caughtStealing: number | null
    baseOnBalls: number | null
    strikeOuts: number | null
    battingAverage: number | null
    onBasePercentage: number | null
    sluggingPercentage: number | null
    totalBases: number | null
  }
}

interface LeagueRosterProps {
  league: League
  onBack?: () => void
}

// Helper function to clean up manager names that might be IDs
function cleanManagerName(ownerName: string | null): string | null {
  if (!ownerName) return null
  
  const trimmed = ownerName.trim()
  
  // Check if it looks like a GUID/ID (common patterns)
  const isGuidPattern = /^[\{\(]?[A-F0-9]{8}[-]?[A-F0-9]{4}[-]?[A-F0-9]{4}[-]?[A-F0-9]{4}[-]?[A-F0-9]{12}[\}\)]?$/i
  const isShortIdPattern = /^[A-Z0-9]{8,}$/i
  
  if (isGuidPattern.test(trimmed) || isShortIdPattern.test(trimmed)) {
    // This looks like an ID, not a readable name
    return null
  }
  
  // Check for other non-readable patterns
  if (trimmed.length < 2 || trimmed.includes('$') || trimmed.includes('#')) {
    return null
  }
  
  // If it passes our checks, return the cleaned name
  return trimmed
}

export default function LeagueRoster({ league, onBack }: LeagueRosterProps) {
  const [teams, setTeams] = useState<Team[]>([])
  const [selectedTeam, setSelectedTeam] = useState<Team | null>(null)
  const [roster, setRoster] = useState<RosterPlayer[]>([])
  const [loading, setLoading] = useState(true)
  const [rosterLoading, setRosterLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [showSyncModal, setShowSyncModal] = useState(false)
  const [syncCredentials, setSyncCredentials] = useState({ swid: '', espn_s2: '' })
  const [leagueSettings, setLeagueSettings] = useState<ScoringSettings | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)

  // Sync straight away with the ESPN login saved in Settings; ask only if there is none.
  const startSync = async () => {
    try {
      const r = await fetch(`/api/leagues/${league.id}/credentials`)
      const d = r.ok ? await r.json() : null
      if (d?.has_credentials) return syncRoster()
    } catch {
      // fall through to asking
    }
    setShowSyncModal(true)
  }

  const fetchLeagueSettings = useCallback(async () => {
    try {
      const response = await fetch(`/api/leagues/${league.id}/settings`)
      const data = await response.json()
      
      if (response.ok && data.scoringSettings) {
        setLeagueSettings(data.scoringSettings)
      }
    } catch (err) {
      console.warn('Could not fetch league settings:', err)
    }
  }, [league.id])

  const fetchTeams = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      console.log('Fetching teams for league:', league.id)
      
      const response = await fetch(`/api/leagues/${league.id}/teams`)
      const data = await response.json()

      console.log('Teams API response:', { ok: response.ok, status: response.status, data })

      if (!response.ok) {
        throw new Error(data.error || `Failed to fetch teams: ${response.status}`)
      }

      setTeams(data.teams || [])
    } catch (err) {
      console.error('Error fetching teams:', err)
      setError(err instanceof Error ? err.message : 'An error occurred while fetching teams')
    } finally {
      setLoading(false)
    }
  }, [league.id])

  useEffect(() => {
    fetchLeagueSettings()
    fetchTeams()
  }, [fetchLeagueSettings, fetchTeams])

  const fetchRoster = async (team: Team) => {
    try {
      setRosterLoading(true)
      setSelectedTeam(team)
      
      const response = await fetch(`/api/leagues/${league.id}/teams/${team.id}/roster`)
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || 'Failed to fetch roster')
      }

      setRoster(data.roster)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred')
    } finally {
      setRosterLoading(false)
    }
  }

  const syncRoster = async () => {
    try {
      console.log('🔄 Starting sync process...')
      console.log('League ID:', league.id)
      console.log('Credentials provided:', { 
        swid: syncCredentials.swid ? 'Present' : 'Missing', 
        espn_s2: syncCredentials.espn_s2 ? 'Present' : 'Missing' 
      })
      
      setSyncing(true)
      setSyncError(null)
      
      console.log('Making sync API request...')
      const response = await fetch(`/api/leagues/${league.id}/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(syncCredentials)
      })
      
      console.log('Sync API response status:', response.status)

      const data = await response.json()
      console.log('Sync API response data:', data)

      if (!response.ok) {
        console.error('Sync API error:', data.error)
        throw new Error(data.error || 'Failed to sync roster data')
      }

      console.log('✅ Sync successful! Refreshing data...')
      
      // Refresh league settings, teams and rosters after successful sync
      await fetchLeagueSettings()
      await fetchTeams()
      if (selectedTeam) {
        await fetchRoster(selectedTeam)
      }

      setShowSyncModal(false)
      setSyncCredentials({ swid: '', espn_s2: '' })
      
      // Show success message briefly
      const successMessage = `Successfully synced ${data.playersProcessed} players!`
      console.log(successMessage)
      setSyncError(null)
      
    } catch (err) {
      console.error('❌ Error syncing roster:', err)
      setSyncError(err instanceof Error ? err.message : 'An error occurred while syncing')
    } finally {
      setSyncing(false)
    }
  }

  const formatStat = (value: number | null, decimals: number = 0): string => {
    if (value === null || value === undefined) return 'N/A'
    return decimals > 0 ? value.toFixed(decimals) : value.toString()
  }

  const isPitcher = (player: RosterPlayer): boolean => {
    return player.primaryPosition === 'SP' || 
           player.primaryPosition === 'RP' || 
           player.primaryPosition === 'P'
  }

  const getPositionColor = (position: string): string => {
    const colorMap: { [key: string]: string } = {
      'C': 'bg-accent-soft text-accent-fg',
      '1B': 'bg-positive-soft text-positive',
      '2B': 'bg-warning-soft text-warning',
      '3B': 'bg-raised text-purple-400',
      'SS': 'bg-negative-soft text-negative',
      'OF': 'bg-accent-soft text-accent-fg',
      'UTIL': 'bg-raised text-fg',
      'SP': 'bg-raised text-orange-400',
      'RP': 'bg-raised text-pink-400',
      'P': 'bg-raised text-teal-400',
      'BENCH': 'bg-raised text-fg-subtle'
    }
    return colorMap[position] || 'bg-raised text-fg'
  }

  // Hybrid Data Source: ESPN rosters + MLB Stats API for accurate statistics
  // Database field mapping for user's league categories: R, TB, RBI, SB, OBP, K, QS, ERA, WHIP, SVHD
  // Note: Stats now sourced from official MLB API for accuracy (saves, holds, quality starts, etc.)
  const statIdToFieldMap: { [key: number]: { field: keyof RosterPlayer['stats'], label: string, decimals?: number, isPitcherStat?: boolean } } = {
    // Position Player Stats (confirmed from user's league)
    9: { field: 'onBasePercentage', label: 'OBP', decimals: 3 }, // On Base Percentage - ESPN Stat 9 (backup)
    17: { field: 'onBasePercentage', label: 'OBP', decimals: 3 }, // On Base Percentage - ESPN Stat 17 (CONFIRMED from discovery)
    // Note: TB (Total Bases) is calculated, not from ESPN directly
    20: { field: 'runs', label: 'R' }, // Runs - USER'S LEAGUE
    21: { field: 'rbi', label: 'RBI' }, // RBI - USER'S LEAGUE
    23: { field: 'stolenBases', label: 'SB' }, // Stolen Bases - USER'S LEAGUE
    
    // TB mapping for display (calculated field, not direct ESPN stat)
    999: { field: 'totalBases', label: 'TB' }, // Special ID for calculated Total Bases
    
    // Other position player stats (available but not in user's league)
    0: { field: 'atBats', label: 'AB' },
    1: { field: 'hits', label: 'H' },
    2: { field: 'battingAverage', label: 'AVG', decimals: 3 },
    3: { field: 'doubles', label: '2B' },
    4: { field: 'triples', label: '3B' },
    5: { field: 'homeRuns', label: 'HR' },
    8: { field: 'baseOnBalls', label: 'BB' },
    10: { field: 'strikeOuts', label: 'SO' },
    18: { field: 'sluggingPercentage', label: 'SLG', decimals: 3 },
    
    // Pitcher Stats (confirmed from user's league)
    41: { field: 'sluggingPercentage', label: 'WHIP', decimals: 2, isPitcherStat: true }, // WHIP - USER'S LEAGUE
    47: { field: 'onBasePercentage', label: 'ERA', decimals: 2, isPitcherStat: true }, // ERA - USER'S LEAGUE
    48: { field: 'strikeOuts', label: 'K', isPitcherStat: true }, // Strikeouts - USER'S LEAGUE
    
    // Pitcher stats (using repurposed database fields) - CONFIRMED ESPN STAT IDs:
    46: { field: 'triples', label: 'QS', isPitcherStat: true }, // Quality Starts - ESPN Stat ID 46 (CONFIRMED)
    61: { field: 'homeRuns', label: 'SVHD', isPitcherStat: true }, // Saves+Holds - ESPN Stat ID 61 (TESTING)
    
    // Other pitcher stats (available but not in user's league)
    32: { field: 'gamesPlayed', label: 'G', isPitcherStat: true }, // Games Pitched
    33: { field: 'atBats', label: 'GS', isPitcherStat: true }, // Games Started (repurposed)
    34: { field: 'totalBases', label: 'IP', decimals: 1, isPitcherStat: true }, // Innings Pitched (repurposed)
    39: { field: 'baseOnBalls', label: 'BB', isPitcherStat: true }, // Walks Allowed
    53: { field: 'runs', label: 'W', isPitcherStat: true }, // Wins (repurposed)
    54: { field: 'hits', label: 'L', isPitcherStat: true }, // Losses (repurposed)
    57: { field: 'doubles', label: 'SV', isPitcherStat: true }, // Saves (repurposed)
    63: { field: 'runs', label: 'W', isPitcherStat: true }, // Alternative Wins mapping
    83: { field: 'doubles', label: 'SV', isPitcherStat: true }, // Alternative Saves mapping
    
    // These will be discovered and mapped dynamically during sync
    // The sync route will try multiple ESPN stat IDs and map to the correct fields
  }

  const getLeagueStats = (player: RosterPlayer, isPitcherPlayer: boolean) => {
    // If no league settings, fall back to default stats
    if (!leagueSettings || !leagueSettings.scoringItems) {
      if (isPitcherPlayer) {
        return [
          { field: 'onBasePercentage', label: 'ERA', decimals: 2 },
          { field: 'sluggingPercentage', label: 'WHIP', decimals: 2 },
          { field: 'runs', label: 'W' },
          { field: 'strikeOuts', label: 'K' }
        ]
      } else {
        return [
          { field: 'homeRuns', label: 'HR' },
          { field: 'rbi', label: 'RBI' },
          { field: 'battingAverage', label: 'AVG', decimals: 3 },
          { field: 'stolenBases', label: 'SB' }
        ]
      }
    }

    // Get stats that are actually configured as categories in this league
    const relevantStats = leagueSettings.scoringItems
      .map(item => {
        const statMapping = statIdToFieldMap[item.statId]
        if (!statMapping) {
          console.warn(`Unknown ESPN stat ID: ${item.statId}. Please add mapping for this category.`)
        console.info(`Missing category - if this is QS/SVHD/OBP, try adding stat ID ${item.statId} to the mapping.`)
          return null
        }
        
        // Determine if this stat is for pitchers vs position players
        const isStatForPitcher = statMapping.isPitcherStat || false
        
        // Only include stats relevant to this player type
        if (isPitcherPlayer !== isStatForPitcher) {
          return null
        }
        
        return {
          ...statMapping,
          points: item.points,
          isReverseItem: item.isReverseItem // For categories where lower is better (ERA, WHIP)
        }
      })
      .filter(stat => stat !== null) // Remove null entries (unmapped or wrong player type)
      .slice(0, 6) // Limit display to prevent UI overflow

    return relevantStats
  }

  const isPointsLeague = (): boolean => {
    return leagueSettings?.scoringType === 'H2H_POINTS'
  }

  if (loading) {
    return (
      <div className="bg-surface rounded-lg border border-line p-6">
        <div className="animate-pulse">
          <div className="h-6 bg-hover rounded-sm w-1/4 mb-4"></div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[...Array(6)].map((_, i) => (
              <div key={i} className="h-24 bg-hover rounded-sm"></div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="bg-surface rounded-lg border border-line p-6">
        <div className="text-center">
          <div className="text-negative mb-4">
            <h3 className="font-semibold mb-2">Error Loading League Data</h3>
            <p className="text-sm">{error}</p>
          </div>
          <div className="space-x-4">
            <button
              onClick={fetchTeams}
              className="btn btn-primary"
            >
              Try Again
            </button>
            <button
              onClick={() => window.location.reload()}
              className="btn btn-secondary"
            >
              Refresh Page
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="bg-surface rounded-lg border border-line p-6">
      <div className="mb-6">
        {onBack && (
          <button onClick={onBack} className="btn btn-ghost btn-sm -ml-3 mb-2">
            <ArrowLeft className="size-4" aria-hidden /> Leagues
          </button>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="page-title truncate">{league.name}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-fg-subtle">
              <span>{league.platform}</span>
              <span>{league.season} season</span>
              <span>{league.teamCount} teams</span>
            </p>
          </div>
          {league.platform === 'ESPN' && (
            <button
              onClick={startSync}
              disabled={syncing}
              className="btn btn-primary self-start sm:self-auto"
            >
              <RefreshCw className={`size-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden />
              {syncing ? 'Syncing…' : 'Sync rosters'}
            </button>
          )}
        </div>
        {syncError && <p role="alert" className="mt-3 text-sm text-negative">Sync failed: {syncError}</p>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Teams List */}
        <div>
          <h3 className="section-title mb-4">Teams</h3>
          <div className="space-y-2 lg:max-h-96 lg:overflow-y-auto">
            {teams.map((team) => (
              <button
                key={team.id}
                onClick={() => fetchRoster(team)}
                aria-pressed={selectedTeam?.id === team.id}
                className={`w-full px-4 py-3 text-left border rounded-md hover:bg-raised ${
                  selectedTeam?.id === team.id ? 'border-accent bg-accent-soft' : 'border-line'
                }`}
              >
                <div className="flex justify-between items-start gap-3">
                  <div className="min-w-0">
                    <h4 className="font-semibold text-fg truncate">
                      {team.name && team.name.trim() && team.name !== 'Unknown Team' 
                        ? team.name 
                        : `Team ${team.id.slice(-3)}`}
                    </h4>
                    <p className="text-sm text-fg-subtle truncate">
                      Manager: {cleanManagerName(team.ownerName) || 'Unknown Manager'}
                    </p>
                  </div>
                  <div className="shrink-0 text-right text-sm tabular">
                    {team.wins !== null && team.losses !== null && (
                      <p className="text-fg-muted">{team.wins}-{team.losses}</p>
                    )}
                    {isPointsLeague() && team.pointsFor != null && team.pointsFor > 0 && (
                      <p className="text-fg-subtle">{team.pointsFor.toFixed(1)} pts</p>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Roster Display */}
        <div>
          {selectedTeam ? (
            <>
              <h3 className="section-title mb-4">
                {selectedTeam.name} Roster
              </h3>
              {rosterLoading ? (
                <div className="animate-pulse space-y-2">
                  {[...Array(8)].map((_, i) => (
                    <div key={i} className="h-16 bg-hover rounded-sm"></div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2 lg:max-h-96 lg:overflow-y-auto">
                  {roster.length > 0 ? (
                    roster.map((player) => (
                      <div key={`${player.id}-${player.position}`} className="border border-line rounded-md p-3">
                        <div className="flex justify-between items-start gap-3 mb-2">
                          <PlayerPhoto player={{ name: player.fullName, position: player.primaryPosition }} />
                          <div className="min-w-0 flex-1">
                            <h4 className="font-semibold text-fg">{player.fullName}</h4>
                            <p className="text-sm text-fg-subtle">
                              {player.primaryPosition} • {player.acquisitionType || 'Unknown'}
                            </p>
                          </div>
                          <span className={`px-2 py-1 rounded-full text-xs font-medium ${getPositionColor(player.position)}`}>
                            {player.position}
                          </span>
                        </div>
                        
                        {player.stats && (() => {
                          const playerIsPitcher = isPitcher(player)
                          const statsToShow = getLeagueStats(player, playerIsPitcher)
                          const showPointValues = isPointsLeague()
                          
                          return (
                            <div className={`grid gap-2 text-xs text-fg-subtle ${
                              statsToShow.length <= 4 ? 'grid-cols-4' : 'grid-cols-5'
                            }`}>
                              {statsToShow.map((stat, index) => {
                                const value = player.stats && player.stats[stat.field as keyof typeof player.stats]
                                const formattedValue = formatStat(value as number, stat.decimals || 0)
                                // For category leagues, show if it's a reverse category (lower is better)
                                const label = showPointValues && stat.points 
                                  ? `${stat.label} (${stat.points})` 
                                  : stat.isReverseItem 
                                    ? `${stat.label}*` // Add asterisk for reverse categories like ERA, WHIP
                                    : stat.label
                                
                                return (
                                  <div key={index} className="text-center">
                                    <p className="font-medium">{formattedValue}</p>
                                    <p>{label}</p>
                                  </div>
                                )
                              })}
                            </div>
                          )
                        })()}
                      </div>
                    ))
                  ) : (
                    <p className="text-fg-subtle text-center py-8">
                      No roster data available for this team
                    </p>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="text-center py-8 text-fg-subtle">
              <p>Select a team to view their roster</p>
            </div>
          )}
        </div>
      </div>

      {/* Sync dialog: only when no ESPN login is saved for this league */}
      {showSyncModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
          onClick={() => setShowSyncModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sync-title"
            className="w-full max-w-md rounded-lg border border-line-strong bg-surface p-6 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="sync-title" className="section-title">Sync ESPN rosters</h3>
            <p className="mt-2 text-sm text-fg-muted">
              Enter your ESPN cookies to pull the latest rosters. To skip this step next time, save them in{' '}
              <Link href="/settings" className="text-accent-fg hover:underline">Settings</Link>.
            </p>

            <div className="mt-6 space-y-4">
              <div>
                <label htmlFor="swid" className="field-label">SWID</label>
                <input
                  id="swid"
                  type="text"
                  autoComplete="off"
                  value={syncCredentials.swid}
                  onChange={(e) => setSyncCredentials(prev => ({ ...prev, swid: e.target.value }))}
                  className="input"
                  placeholder="{XXXXXXXX-XXXX-...}"
                />
              </div>
              <div>
                <label htmlFor="espn_s2" className="field-label">espn_s2</label>
                <input
                  id="espn_s2"
                  type="password"
                  autoComplete="off"
                  value={syncCredentials.espn_s2}
                  onChange={(e) => setSyncCredentials(prev => ({ ...prev, espn_s2: e.target.value }))}
                  className="input"
                  placeholder="Paste the espn_s2 cookie"
                />
              </div>
            </div>

            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                onClick={() => {
                  setShowSyncModal(false)
                  setSyncCredentials({ swid: '', espn_s2: '' })
                }}
                disabled={syncing}
                className="btn btn-secondary"
              >
                Cancel
              </button>
              <button
                onClick={() => syncRoster()}
                disabled={syncing || !syncCredentials.swid || !syncCredentials.espn_s2}
                className="btn btn-primary"
              >
                {syncing ? 'Syncing…' : 'Sync rosters'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}