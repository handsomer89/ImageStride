import type { Caution } from './alignment'
import type { Face } from '../faces'

export type Candidate = {
  index: number
  avatar: string
  area: Face
  warning?: Caution
  score?: number
}
export type Verdict = 'likely' | 'review' | 'different' | 'none' | 'failed' | 'manual'
export type Assessment = { verdict: Verdict; reason: string; best?: number }
export type Choice = { index: number; manual: boolean }
export type MatchRow = Assessment & { id: string; candidates: Candidate[] }

// Scores are raw cosine similarities, not identity probabilities. The upper
// threshold and runner-up guard intentionally favor review over recall.
export const recommend = 0.64
export const review = 0.33
export const margin = 0.1

export function similarity(a: Float32Array, b: Float32Array) {
  if (a.length !== 128 || b.length !== 128) throw Error('无法比较人物特征')
  let dot = 0,
    aa = 0,
    bb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  const score = dot / Math.sqrt(aa * bb)
  if (!Number.isFinite(score)) throw Error('没有有效的人脸特征')
  return Math.max(-1, Math.min(1, score))
}

export function assess(candidates: Candidate[], source?: Caution, manual = false): Assessment {
  if (!candidates.length) return { verdict: 'none', reason: '没有可用人脸' }
  if (manual) return { verdict: 'manual', reason: '请点选目标人物' }
  const ranked = candidates
    .filter((c): c is Candidate & { score: number } => c.score !== undefined && Number.isFinite(c.score))
    .sort((a, b) => b.score - a.score)
  const [lead, second] = ranked
  if (!lead) return { verdict: 'review', reason: '无法评分，请手选' }
  const best = lead.index
  if (lead.score < review) return { best, verdict: 'different', reason: '相似度偏低' }
  if (second && (second.score >= recommend || lead.score - second.score < margin))
    return { best, verdict: 'review', reason: '多人相似' }
  if (source) return { best, verdict: 'review', reason: '样片' + source }
  if (lead.warning) return { best, verdict: 'review', reason: lead.warning }
  if (ranked.length < candidates.length) return { best, verdict: 'review', reason: '部分人脸未评分' }
  if (lead.score < recommend) return { best, verdict: 'review', reason: '相似度不足' }
  return { best, verdict: 'likely', reason: '推荐' }
}

export function recommended(row: MatchRow): Choice | undefined {
  if (row.verdict === 'likely' && row.best !== undefined && row.candidates.some((c) => c.index === row.best))
    return { index: row.best, manual: false }
}

// A row can explicitly nominate a single person, including a correction to the
// ranking. An unconfirmed alternative cannot be included in a bulk selection.
export function selectedCandidate(row: MatchRow, choice?: Choice) {
  if (!choice || (!choice.manual && recommended(row)?.index !== choice.index)) return
  return row.candidates.find((c) => c.index === choice.index)
}

export function scoreText(c: Candidate) {
  return c.score === undefined ? '未评分' : c.score.toFixed(3)
}
