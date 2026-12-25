// Efficiency mode: local task analysis and tier choice (C6-L, owned by Claude).
// Pure and deterministic: no network, no provider calls, no randomness, no stored text.
// route({prompt, stage, available, stats, minTier}); a legacy `workspace` field is accepted and ignored -> {category, tier, mode, reason, questions}

export const TIERS = ['quick', 'balanced', 'deep']
export const CATEGORIES = ['chat', 'fact', 'explain', 'writing', 'creative', 'code', 'debug', 'plan', 'research', 'sensitive', 'general']
export const STAGES = ['send', 'preview', 'answered', 'retry']
export const PROVIDERS = ['codex', 'claude']

// Never below Balanced for these, whatever the hints or learned stats say.
const FLOOR = {code: 'balanced', debug: 'balanced', plan: 'balanced', research: 'balanced', sensitive: 'balanced'}
// Which single provider answers when the user did not ask for one.
const PREFER = {code: 'codex', debug: 'codex', fact: 'codex', plan: 'codex', chat: 'codex', general: 'codex',
  writing: 'claude', creative: 'claude', explain: 'claude', research: 'claude', sensitive: 'claude'}
const BASE = {chat: 0, fact: 0, explain: .1, writing: .1, creative: .2, code: .25, debug: .25, plan: .2, research: .35, sensitive: .25, general: .1}
const WHY = {chat: 'small talk', fact: 'short factual question', explain: 'explanation', writing: 'writing task',
  creative: 'creative task', code: 'code task', debug: 'debugging', plan: 'plan or decision', research: 'in-depth analysis',
  sensitive: 'sensitive decision', general: 'general question'}
// Tie order: the more specific and safety-relevant category wins.
const ORDER = ['sensitive', 'debug', 'code', 'research', 'plan', 'creative', 'writing', 'explain', 'fact', 'chat', 'general']

const KEYWORDS = {
  sensitive: /\b(doctor|medical|medicine|medication|dose|dosage|symptoms?|diagnos\w*|pregnan\w*|surgery|mental health|depress\w*|anxiety|suicid\w*|self[- ]harm|lawyer|legal|lawsuit|contract|court|visa|immigration|tax(es)?|invest\w*|stocks?|crypto\w*|loans?|mortgage|insurance|emergency)\b/g,
  debug: /\b(bug|fix|crash\w*|not working|doesn'?t work|broken|fail(s|ed|ing)?|debug\w*|issue with|exception|traceback|stack trace)\b/g,
  code: /\b(code|coding|function|script|regex|sql|python|javascript|typescript|java|c\+\+|c#|rust|golang|html|css|api|endpoint|class|algorithm|refactor|implement|compile|unit tests?|program)\b/g,
  research: /\b(research|analy[sz]e|analysis|in[- ]depth|deep dive|comprehensive|report|sources|evidence|study|studies)\b/g,
  plan: /\b(plan|planning|roadmap|strategy|schedule|itinerary|steps to|how should i|should i|compare|versus|vs\.?|pros and cons|decide|decision|budget for)\b/g,
  creative: /\b(story|poem|lyrics|hooks?|titles?|title ideas?|thumbnails?|ideas?|brainstorm|tagline|slogan|captions?|jokes?|creative|names? for)\b/g,
  writing: /\b(rewrite|rephrase|reword|proofread|grammar|edit|summari[sz]e|summary|translate|email|letter|reply to|cover letter|essay|paragraph|shorten|expand|caption)\b/g,
  explain: /\b(explain|why|how does|how do|what is|what are|meaning of|difference between|eli5|teach me|understand)\b/g,
  chat: /^(hi|hii+|hello|hey|thanks|thank you|thx|ok|okay|good (morning|night|evening)|bye)\b/g,
}
const ERROR = /\b(traceback|exception|errno|stack trace|syntaxerror|typeerror|referenceerror|valueerror|keyerror|nullpointer\w*|segmentation fault|undefined is not|cannot read propert\w*|failed with exit code|npm err!)\b|error:/i
const CODE_LINE = /(^|\n)\s*(def |class |function |const |let |var |import |from \S+ import |#include|public |private |select |insert |<\/?[a-z]+[ >])/i
const QUICK = /\b(quick(ly)?|short|brief(ly)?|one[- ]line|tl;?dr|in one sentence|just tell me|in short)\b/i
const DEEP = /\b(detailed|in[- ]depth|thorough(ly)?|deep dive|comprehensive|step[- ]by[- ]step|carefully|in detail)\b/i
const HARD = /\b(architecture|design|optimi[sz]e|refactor|scal(e|ing|able)|performance|security|prove|derive|complex|tricky|edge cases?|production)\b/gi
const MORE = /\b(and also|also|plus|additionally|as well|multiple|several|all of)\b/gi
const QWORD = /^(who|what|when|where|which|whose|how many|how much|is|are|does|do|can|did)\b/

const up = t => TIERS[Math.min(2, TIERS.indexOf(t) + 1)]
const down = t => TIERS[Math.max(0, TIERS.indexOf(t) - 1)]
const atLeast = (t, floor) => (floor && TIERS.indexOf(t) < TIERS.indexOf(floor) ? floor : t)
const count = (re, s) => (s.match(re) || []).length
const cap = s => s[0].toUpperCase() + s.slice(1)

// Local analysis only; exported for tests and for an optional UI preview.
export function analyze(prompt = '') {
  const text = typeof prompt === 'string' ? prompt.slice(0, 20000) : ''
  const lower = text.toLowerCase().trim()
  const words = lower.match(/[\p{L}\p{N}'’+#-]+/gu) || []
  const n = words.length
  const lines = text.split('\n').length
  const fence = /```/.test(text)
  const codeLike = fence || CODE_LINE.test(text)
  const errorLike = ERROR.test(text)
  const score = Object.fromEntries(CATEGORIES.map(c => [c, 0]))
  for (const [c, re] of Object.entries(KEYWORDS)) score[c] += count(re, lower)
  if (errorLike) score.debug += 3
  if (codeLike) { score.code += 2; if (score.debug) score.debug += 1 }
  if (score.sensitive) score.sensitive += 2
  if (n <= 15 && QWORD.test(lower) && !codeLike) score.fact += 1.5
  if (n <= 4 && score.chat) score.chat += 2
  let best = 'general', top = 0, second = 0
  for (const c of ORDER) {
    if (score[c] > top) { second = top; top = score[c]; best = c } else if (score[c] > second) second = score[c]
  }
  if (!top) best = n <= 3 ? 'chat' : 'general'
  const confidence = top ? Math.min(1, .45 + .12 * top + .08 * (top - second)) : (n <= 3 ? .6 : .3)
  let complexity = BASE[best]
  complexity += Math.min(.35, n / 400)
  complexity += Math.min(.15, (lines - 1) / 40)
  if (count(/\?/g, text) > 1) complexity += .1
  complexity += Math.min(.1, count(MORE, lower) * .05)
  complexity += Math.min(.25, count(HARD, lower) * .1)
  if (codeLike) complexity += .1
  if (fence && lines > 40) complexity += .15
  complexity = Math.min(1, +complexity.toFixed(3))
  const hint = DEEP.test(lower) ? 'deep' : QUICK.test(lower) ? 'quick' : null
  let explicit = null
  const askBoth = /\b(ask both|both of you|both models|second opinion|two opinions|compare (both|the two))\b|@both\b/i.test(text)
  const wantsClaude = /@claude\b|\b(only|just|ask) claude\b|\bclaude only\b/i.test(text)
  const wantsCodex = /@codex\b|\b(only|just|ask) codex\b|\bcodex only\b/i.test(text)
  if (askBoth || (wantsClaude && wantsCodex)) explicit = 'both'
  else if (wantsClaude) explicit = 'claude'
  else if (wantsCodex) explicit = 'codex'
  return {category: best, complexity, confidence: +confidence.toFixed(2), hint, explicit, words: n, codeLike, errorLike}
}

const QUESTIONS = {
  code: ['Which language or tool should it use?', 'What should it take in, and what should it give back?'],
  debug: ['Can you paste the exact error message?', 'What did you expect to happen instead?'],
  creative: ['What is the topic, and who is it for?', 'How long should it be?'],
  writing: ['Who will read it, and what tone do you want?', 'Roughly how long should it be?'],
  plan: ['What is the goal, and by when?', 'Any budget or limits to work within?'],
  research: ['What should the answer focus on?', 'How detailed should it be?'],
  sensitive: ['What decision are you trying to make?'],
  other: ['How detailed should the answer be?'],
}

function questionsFor(a, tier, stage) {
  if (stage !== 'send' || tier === 'quick') return []
  const vague = a.words <= 6 && ['code', 'creative', 'writing', 'plan', 'research', 'debug'].includes(a.category)
  const debugNoDetail = a.category === 'debug' && !a.errorLike && !a.codeLike
  if (!(a.confidence < .5 || vague || debugNoDetail)) return []
  let list = QUESTIONS[a.category] || QUESTIONS.other
  if (a.category === 'debug' && (a.errorLike || a.codeLike)) list = [QUESTIONS.debug[1]]
  if (a.confidence < .5 && !vague && !debugNoDetail) list = list.slice(0, 1)
  return list.slice(0, 2)
}

function cleanStats(stats) {
  if (!Array.isArray(stats)) return []
  return stats.filter(s => s && CATEGORIES.includes(s.category) && TIERS.includes(s.tier)
    && Number.isInteger(s.positive) && s.positive >= 0 && Number.isInteger(s.negative) && s.negative >= 0)
}

export function route({prompt = '', stage = 'send', available = [], stats = [], minTier} = {}) {
  stage = STAGES.includes(stage) ? stage : 'send'
  const signed = Array.isArray(available) ? PROVIDERS.filter(p => available.includes(p)) : []
  const a = analyze(prompt)
  const notes = []

  // Tier: complexity, then the user's own words, then floors and minTier.
  // Quality-leaning thresholds (about 60/40 quality over savings): Quick only for clearly simple tasks.
  let tier = a.complexity < .2 ? 'quick' : a.complexity < .55 ? 'balanced' : 'deep'
  if (a.hint === 'deep') { tier = 'deep'; notes.push('you asked for detail') }
  else if (a.hint === 'quick' && tier !== 'quick') { tier = down(tier); notes.push('you asked for quick') }
  else if (a.words > 120) notes.push('long request')
  const floor = FLOOR[a.category]
  if (floor && TIERS.indexOf(tier) < TIERS.indexOf(floor)) { tier = floor; notes.push('minimum Balanced') }
  if (TIERS.includes(minTier)) tier = atLeast(tier, minTier)
  if (stage === 'retry') { tier = up(tier); notes.push('retry, one step up') }

  // Learned preferences: deterministic, only with enough evidence, never below floor or minTier.
  if (stage !== 'retry') {
    const rec = t => { const s = cleanStats(stats).find(x => x.category === a.category && x.tier === t); return s ? {p: s.positive, n: s.positive + s.negative} : {p: 0, n: 0} }
    const here = rec(tier)
    const lower = tier === 'quick' ? null : down(tier)
    const lowerOk = lower && atLeast(lower, floor) === lower && (!TIERS.includes(minTier) || atLeast(lower, minTier) === lower) && a.hint !== 'deep'
    if (tier !== 'deep' && here.n >= 5 && (here.n - here.p) / here.n >= .35) {
      notes.push(`learned: ${tier} often missed (${here.n - here.p}/${here.n})`); tier = up(tier)
    } else if (lowerOk && rec(lower).n >= 12 && rec(lower).p / rec(lower).n >= .9) {
      notes.push(`learned: ${lower} worked ${rec(lower).p}/${rec(lower).n}`); tier = lower
    }
  }

  // Mode: explicit request, else one provider suited to the task; fall back to whoever is signed in.
  let mode = a.explicit || PREFER[a.category]
  if (mode === 'both' && signed.length === 1) { notes.push(`only ${cap(signed[0])} signed in`); mode = signed[0] }
  else if (mode !== 'both' && signed.length && !signed.includes(mode)) { notes.push(`${cap(mode)} not signed in`); mode = signed[0] }
  if (!signed.length) notes.push('Sign in first')

  const questions = questionsFor(a, tier, stage)
  const reason = (cap(tier) + ' · ' + WHY[a.category] + (notes.length ? ', ' + notes.join(', ') : '')).slice(0, 140)
  return {category: a.category, tier, mode, reason, questions}
}

// C14-A split recommender (owned by Claude). Quality first, then usage. Pure and deterministic.
// recommendSplit({category, stats}) -> {mode, assignment, confidence, samples, estimate, reason}
// stats come from Learning.splitStats(scope): labels and numbers only. Never starts a Race or picks Manual on its own.
export const SPLIT_MODES = ['split', 'race', 'manual']
export const ASSIGNMENTS = ['default-roles', 'claude-lead', 'codex-lead', 'by-files', 'race-both']
export const DEFAULT_ASSIGNMENT = 'default-roles'
const SPLIT_LABEL = {
  'default-roles': 'Your default roles (Claude designs the system and builds the frontend, Codex advises and builds the backend)',
  'claude-lead': 'Claude leading with Codex reviewing',
  'codex-lead': 'Codex leading with Claude planning and reviewing',
  'by-files': 'A split by files',
  'race-both': 'Both solving the same task',
}
const MIN_SPLIT_SAMPLES = 3
const NEAR = 0.05                       // quality gap still treated as "similar"
const isCount = v => Number.isInteger(v) && v >= 0
const isAvg = v => typeof v === 'number' && Number.isFinite(v) && v >= 0

function cleanSplitStats(stats) {
  if (!Array.isArray(stats)) return []
  return stats.filter(r => r && typeof r === 'object' && CATEGORIES.includes(r.category) && SPLIT_MODES.includes(r.mode)
    && ASSIGNMENTS.includes(r.assignment) && Number.isInteger(r.count) && r.count >= 1
    && ['passes', 'fails', 'positive', 'negative', 'overrides'].every(k => isCount(r[k]))
    && r.passes + r.fails <= r.count && r.positive + r.negative <= r.count
    && ['avgRequests', 'avgRounds', 'avgMinutes'].every(k => isAvg(r[k])) && (r.avgCredits === null || isAvg(r.avgCredits))
    && (r.traced === undefined || (isCount(r.traced) && r.traced <= r.count))
    && (r.expMetRate === undefined || r.expMetRate === null || (isAvg(r.expMetRate) && r.expMetRate <= 1)))
    .map(r => ({...r, traced: r.traced ?? 0, expMetRate: r.traced ? r.expMetRate ?? null : null}))
}

// Smoothed so a handful of samples cannot look perfect. With expectation tracing (C14-E): 40% checks passed,
// 35% of the user's expectations met, 25% ratings. Without it: 60% checks, 40% ratings.
function splitQuality(r) {
  const checks = (r.passes + 1) / (r.passes + r.fails + 2), rating = (r.positive + 1) / (r.positive + r.negative + 2)
  if (!r.traced || r.expMetRate === null) return 0.6 * checks + 0.4 * rating
  const expectations = (r.expMetRate * r.traced + 1) / (r.traced + 2)
  return 0.4 * checks + 0.35 * expectations + 0.25 * rating
}

export function recommendSplit({category, stats} = {}) {
  const rows = cleanSplitStats(stats).filter(r => r.category === category && r.mode === 'split' && r.count >= MIN_SPLIT_SAMPLES)
  if (!rows.length) return {mode: 'split', assignment: DEFAULT_ASSIGNMENT, confidence: 'default', samples: 0, estimate: null,
    reason: SPLIT_LABEL[DEFAULT_ASSIGNMENT] + '. Not enough similar past tasks yet to suggest anything else.'}
  const order = r => ASSIGNMENTS.indexOf(r.assignment)
  const scored = rows.map(r => ({r, q: splitQuality(r)})).sort((a, b) => b.q - a.q || order(a.r) - order(b.r))
  const near = scored.filter(s => scored[0].q - s.q <= NEAR)
    .sort((a, b) => a.r.avgRequests - b.r.avgRequests || a.r.avgRounds - b.r.avgRounds || order(a.r) - order(b.r))
  const pick = near[0].r
  const cheaper = near.length > 1 && near.slice(1).some(s => s.r.avgRequests > pick.avgRequests)
  const checked = pick.passes + pick.fails
  const parts = [checked ? Math.round(100 * pick.passes / checked) + '% checks passed' : 'no checks recorded']
  if (pick.traced && pick.expMetRate !== null) parts.push(Math.round(100 * pick.expMetRate) + '% of your expectations met')
  if (pick.positive + pick.negative) parts.push(pick.positive + ' of ' + (pick.positive + pick.negative) + ' rated helpful')
  const reason = (SPLIT_LABEL[pick.assignment] + ' did best across ' + pick.count + ' similar tasks (' + parts.join(', ') + ')'
    + (cheaper ? ', with fewer requests' : '') + (pick.avgCredits === null ? '. Credit cost unknown.' : '.')).slice(0, 220)
  return {mode: 'split', assignment: pick.assignment, confidence: pick.count >= 12 ? 'high' : pick.count >= 6 ? 'medium' : 'low',
    samples: pick.count, estimate: {requests: Math.round(pick.avgRequests), minutes: Math.round(pick.avgMinutes)}, reason}
}

// C16 profiles (owned by Claude). The default is Dual mode with Claude and Codex only; everything else stays off.
// "My Toy Story" is the user's opt-in hierarchy: leads (Claude, Codex) monitor a manager (Antigravity),
// which directs workers (Copilot, local Ollama model). Lower tiers only produce proposals that a lead reviews.
export const PROFILES = ['default', 'toy-story']
export const DEFAULT_PROFILE = 'default'
export const HELPERS = ['agy', 'copilot', 'local']
export const TOY_STORY = Object.freeze({
  name: 'My Toy Story',
  tiers: [{tier: 'leads', members: ['claude', 'codex']}, {tier: 'manager', members: ['agy']}, {tier: 'workers', members: ['copilot', 'local']}],
  roles: {
    claude: 'System design and frontend; reviews everything below',
    codex: 'Backend and recommendations to Claude; reviews everything below',
    agy: 'Manager: breaks work down, research, test lists, docs; directs the workers',
    copilot: 'Worker: small focused code edits, git and pull request wording, quick reviews',
    local: 'Worker on this PC: private notes, summaries, sorting, first drafts',
  },
  flow: [
    'You set the task and your expectations',
    'Claude designs the system; Codex recommends and takes the backend',
    'Antigravity breaks the agreed work into jobs for the workers',
    'Copilot and the local model do their jobs and return proposals',
    'Claude and Codex review every proposal before it is used',
    'You approve the final result before anything changes',
  ],
})
export const JOB_KINDS = ['breakdown', 'research', 'test-planning', 'docs', 'small-edit', 'git', 'review', 'summary', 'classify', 'draft']
// Preference order per job: first enabled helper wins. The manager (agy) leads planning-type jobs.
const JOB_PREFERENCE = {
  breakdown: ['agy'], research: ['agy', 'local'], 'test-planning': ['agy', 'copilot'], docs: ['agy', 'local'],
  'small-edit': ['copilot', 'local'], git: ['copilot'], review: ['copilot', 'agy', 'local'],
  summary: ['local', 'agy'], classify: ['local', 'copilot'], draft: ['local', 'copilot', 'agy'],
}
const TIER_OF = {agy: 'manager', copilot: 'workers', local: 'workers'}

export function profileProviders(profile) {
  return profile === 'toy-story' ? ['claude', 'codex', ...HELPERS] : ['claude', 'codex']
}

// Which helper should take a job. area: 'frontend' | 'backend' | 'system' decides which lead reviews it.
export function assignWorker({job, enabled = [], private: isPrivate = false, area = 'system'} = {}) {
  const on = Array.isArray(enabled) ? HELPERS.filter(h => enabled.includes(h)) : []
  const reviewer = area === 'backend' ? 'codex' : 'claude'
  if (!JOB_KINDS.includes(job)) return {worker: null, tier: null, reviewer, reason: 'Unknown job type; Claude or Codex will handle it.'}
  if (isPrivate) {
    return on.includes('local') ? {worker: 'local', tier: 'workers', reviewer, reason: 'Private job: kept on this PC with the local model.'}
      : {worker: null, tier: null, reviewer, reason: 'Private job: switch on the local model to keep it on this PC, or a lead will handle it.'}
  }
  const worker = JOB_PREFERENCE[job].find(h => on.includes(h)) || null
  if (!worker) return {worker: null, tier: null, reviewer, reason: 'No switched-on helper suits this job; Claude or Codex will handle it.'}
  return {worker, tier: TIER_OF[worker], reviewer, reason: TOY_STORY.roles[worker].split(':')[0] + ' takes this ' + job.replace('-', ' ') + ' job; ' + (reviewer === 'codex' ? 'Codex' : 'Claude') + ' reviews it.'}
}
