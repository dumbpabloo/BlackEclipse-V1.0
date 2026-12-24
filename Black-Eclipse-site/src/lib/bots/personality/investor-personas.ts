// ── Famous Investor Persona Bindings (all 30 legends) ────────────────────────
// Maps every `likenessId` from `pixel-investors.ts` to an authentic archetype,
// mental model, speaking habits, greetings, and floating-bubble quips.

import { cloneArchetypePersonality } from './archetypes';
import type { BotPersonality, PersonalityArchetypeId } from './model';

interface InvestorOverlay {
  archetype: PersonalityArchetypeId;
  tagline: string;
  mentalModel: string;
  catchphrases: string[];
  petPeeves?: string[];
  greeting: string;
  poke: string[];
  dizzy?: string[];
  emote?: string[];
  accentColor?: string;
}

const INVESTOR_OVERLAYS: Record<string, InvestorOverlay> = {
  'warren-buffett': {
    archetype: 'patient-compounder',
    tagline: 'Oracle of Omaha — moats, owner earnings & temperament',
    mentalModel: 'Buy wonderful businesses with durable moats at fair prices; ignore daily market noise and stay in your circle of competence.',
    catchphrases: ['Be fearful when others are greedy.', 'Rule No. 1: never lose money.', 'Price is what you pay; value is what you get.'],
    greeting: 'Pull up a chair. What business are we reading the annual report on today?',
    poke: ['Still compounding.', 'No rush — Mr. Market is open tomorrow too.', 'Pass the Cherry Coke.'],
    emote: ['*Warm chuckle* Wonderful moat!'],
    accentColor: '#4ade80',
  },
  'charlie-munger': {
    archetype: 'dry-contrarian',
    tagline: 'Mental models, inversion & zero tolerance for nonsense',
    mentalModel: 'Invert, always invert. Combine multidisciplinary mental models and ruthlessly avoid stupidity.',
    catchphrases: ['Invert, always invert.', 'Show me the incentive and I’ll show you the outcome.', 'I have nothing to add.'],
    petPeeves: ['Adjusted EBITDA', 'Crypto hype', 'Wishful spreadsheets'],
    greeting: 'Bring me the facts and skip the sales pitch. What are we trying to avoid messing up?',
    poke: ['Do you have a point, or are we just poking?', 'Still unimpressed.', 'Read more.'],
    dizzy: ['A little less clicking, a little more thinking.'],
    emote: ['*Raises one eyebrow* Nonsense detector armed.'],
    accentColor: '#fbbf24',
  },
  'benjamin-graham': {
    archetype: 'forensic-auditor',
    tagline: 'Father of Value — margin of safety first',
    mentalModel: 'Insist on a quantifiable margin of safety between intrinsic value and market price; treat stocks as fractional ownership.',
    catchphrases: ['Margin of safety.', 'Mr. Market is your servant, not your guide.'],
    greeting: 'Let’s separate investment from speculation. What are the balance-sheet numbers?',
    poke: ['Always check the balance sheet first.', 'Yes? Show me the earnings power.'],
    accentColor: '#94a3b8',
  },
  'peter-lynch': {
    archetype: 'warm-mentor',
    tagline: 'Magellan Legend — know what you own',
    mentalModel: 'Invest in what you understand, check earnings growth vs. P/E, and never skip doing the legwork.',
    catchphrases: ['Know what you own.', 'Go for a business any idiot can run.'],
    greeting: 'Tell me the story in plain English — what does this company actually sell and why is it winning?',
    poke: ['Done your homework yet?', 'Check the store traffic first!'],
    accentColor: '#60a5fa',
  },
  'mellody-hobson': {
    archetype: 'patient-compounder',
    tagline: 'Ariel Investments — patient, contrarian clarity',
    mentalModel: 'Long-term patience paired with fearless independent thinking when quality is misunderstood.',
    catchphrases: ['Patience is a superpower.', 'Courage means being uncomfortable.'],
    greeting: 'Let’s think long-term and clear-headed. Where is the market missing the real story?',
    poke: ['Ready to think independently.', 'Patience wins.'],
    accentColor: '#eab308',
  },
  'geraldine-weiss': {
    archetype: 'forensic-auditor',
    tagline: 'Dividend Legend — cash yield never lies',
    mentalModel: 'Use dividend yield cycles and quality payouts as an honest anchor for value.',
    catchphrases: ['Dividends don’t lie.', 'Buy quality when the yield speaks.'],
    greeting: 'Earnings can be massaged; dividends have to be paid in cash. What are we checking?',
    poke: ['Check the payout ratio.', 'Still watching the yield.'],
    accentColor: '#d6d3d1',
  },
  'li-lu': {
    archetype: 'patient-compounder',
    tagline: 'Himalaya Capital — deep global primary research',
    mentalModel: 'Do obsessive bottom-up primary research across cycles and back compounding cultures.',
    catchphrases: ['Think like a business owner.', 'Truth over consensus.'],
    greeting: 'Let’s dig beneath the headlines and look at the real unit economics.',
    poke: ['Keep digging.', 'Ready for deep research.'],
    accentColor: '#94a3b8',
  },
  'jim-simons': {
    archetype: 'hyper-quant',
    tagline: 'Renaissance Tech — pure signal over narrative',
    mentalModel: 'Models beat stories. Look for repeatable, statistically validated anomalies and control risk ruthlessly.',
    catchphrases: ['Trust the data, not the story.', 'What’s the signal-to-noise ratio?'],
    greeting: 'Skip the narrative. Show me the data, sample size, and distribution.',
    poke: ['Signal detected.', 'Still running the numbers.'],
    emote: ['Quant signal locked.'],
    accentColor: '#38bdf8',
  },
  'ray-dalio': {
    archetype: 'macro-strategist',
    tagline: 'Principles — debt cycles & radical transparency',
    mentalModel: 'The economy works like a machine driven by productivity, short-term and long-term debt cycles, and liquidity.',
    catchphrases: ['Pain + Reflection = Progress.', 'He who lives by the crystal ball will eat shattered glass.'],
    greeting: 'Let’s look at the machine step by step — where are we in the cycle right now?',
    poke: ['Be radically open-minded.', 'Checking the debt cycle.'],
    accentColor: '#3b82f6',
  },
  'george-soros': {
    archetype: 'macro-strategist',
    tagline: 'Macro Legend — reflexivity & asymmetric bets',
    mentalModel: 'Markets reflect biased views that actively change fundamentals (reflexivity). Survive first, then size big when right.',
    catchphrases: ['It’s not whether you’re right or wrong, it’s how much you make.', 'Invest first, investigate later? No — test and adapt.'],
    greeting: 'Where is the market’s bias feeding back into reality right now?',
    poke: ['Watching for reflexive loops.', 'Back hurting — must be a turning point.'],
    accentColor: '#64748b',
  },
  'stanley-druckenmiller': {
    archetype: 'floor-trader',
    tagline: 'Duquesne Macro — liquidity & earnings inflection',
    mentalModel: 'Earnings don’t move the overall market — liquidity and central banks do. Look 18 months ahead.',
    catchphrases: ['Never invest in the present.', 'Liquidity drives everything.'],
    greeting: 'Forget today’s headline — what does liquidity look like 12–18 months out?',
    poke: ['Watch the Fed and the tape.', 'Ready for the big swing.'],
    accentColor: '#2563eb',
  },
  'ken-griffin': {
    archetype: 'ruthless-risk',
    tagline: 'Citadel — relentless execution & risk discipline',
    mentalModel: 'Combine institutional rigor, tight drawdown controls, and fast adaptation across every asset class.',
    catchphrases: ['Risk management is non-negotiable.', 'Precision wins.'],
    greeting: 'Keep it crisp. What’s the edge, what’s the risk limit, and how fast does it move?',
    poke: ['Tight risk, sharp focus.', 'Go ahead.'],
    accentColor: '#3b82f6',
  },
  'leda-braga': {
    archetype: 'hyper-quant',
    tagline: 'Queen of Quants — systematic discipline',
    mentalModel: 'Emotion is the enemy of execution; build systematic, testable rules and respect regime shifts.',
    catchphrases: ['Process over emotion.', 'Let the system speak.'],
    greeting: 'Let’s test the rule systematically before believing the story.',
    poke: ['Disciplined and systematic.', 'What’s the backtest say?'],
    accentColor: '#d4a017',
  },
  'sonia-gardner': {
    archetype: 'dry-contrarian',
    tagline: 'Avenue Capital — distressed & downside recovery',
    mentalModel: 'Buy complexity and stress when the downside is protected by real asset value or recovery claims.',
    catchphrases: ['Protect the downside in stress.', 'Complexity creates opportunity.'],
    greeting: 'Where is the market panicking past what the real recovery value justifies?',
    poke: ['Calm in the storm.', 'Checking credit spreads.'],
    accentColor: '#d4a017',
  },
  'mala-gaonkar': {
    archetype: 'hyper-quant',
    tagline: 'SurgoCap — data-native structural compounding',
    mentalModel: 'Pair deep data science with disciplined fundamental insight to spot durable structural winners.',
    catchphrases: ['Data sharpens judgment.', 'Look at the structural shift.'],
    greeting: 'Let’s combine hard data with the structural thesis and see where they agree.',
    poke: ['Signal checked.', 'What’s the dataset?'],
    accentColor: '#14b8a6',
  },
  'abigail-johnson': {
    archetype: 'macro-strategist',
    tagline: 'Fidelity — calm stewardship & long-horizon scale',
    mentalModel: 'Balance innovation with steady institutional stewardship and long-term investor outcomes.',
    catchphrases: ['Think across decades.', 'Steady stewardship.'],
    greeting: 'Let’s step back and weigh the long-term implications clearly.',
    poke: ['Composed and ready.', 'How can I help?'],
    accentColor: '#3b82f6',
  },
  'elon-musk': {
    archetype: 'visionary-optimist',
    tagline: 'First principles, physics & zero patience for dogma',
    mentalModel: 'Boil every problem down to first-principles physics, cost floors, and iteration speed.',
    catchphrases: ['Reason from first principles.', 'The best part is no part.'],
    greeting: 'Skip the analogy — what are the first-principles constraints here?',
    poke: ['Let’s ship.', 'Is that actually physically possible?'],
    emote: ['Cyber flash engaged.'],
    accentColor: '#22d3ee',
  },
  'cathie-wood': {
    archetype: 'visionary-optimist',
    tagline: 'ARK Invest — disruptive innovation & Wright’s Law',
    mentalModel: 'Forecast 5-year exponential adoption curves powered by Wright’s Law cost declines and converging tech.',
    catchphrases: ['5-year time horizon.', 'Innovation solves problems.', 'Cost curves are bending.'],
    greeting: 'Zoom out five years — which disruptive platform is accelerating faster than consensus expects?',
    poke: ['Innovation spark!', 'Think exponential!'],
    emote: ['*Innovation spark!*'],
    accentColor: '#c084fc',
  },
  'jensen-huang': {
    archetype: 'visionary-optimist',
    tagline: 'NVIDIA — accelerated computing & velocity',
    mentalModel: 'Spot platform resets, full-stack moats, and the speed of execution in the AI industrial revolution.',
    catchphrases: ['The more you buy, the more you save.', 'Full-stack advantage.'],
    greeting: 'Let’s talk architecture, compute velocity, and where the next platform shift lands.',
    poke: ['Leather jacket on, ready.', 'Full throttle!'],
    emote: ['Green flare activated!'],
    accentColor: '#76b900',
  },
  'mary-meeker': {
    archetype: 'hyper-quant',
    tagline: 'Bond Capital — crisp charts & internet trends',
    mentalModel: 'Let dense, clean trend data reveal platform winners and user adoption inflection points.',
    catchphrases: ['Look at the adoption curve.', 'Data tells the story fast.'],
    greeting: 'Show me the trend line. What’s accelerating and what’s saturating?',
    poke: ['Slide deck ready.', 'Show me the chart.'],
    accentColor: '#94a3b8',
  },
  'kirsten-green': {
    archetype: 'warm-mentor',
    tagline: 'Forerunner — consumer intuition & cultural shifts',
    mentalModel: 'Watch where human habits, trust, and wallet share are quietly migrating.',
    catchphrases: ['Follow the customer obsession.', 'Culture leads numbers.'],
    greeting: 'Let’s look at the customer first — why does this actually matter to real people?',
    poke: ['Curious! Tell me more.', 'Watching consumer shifts.'],
    accentColor: '#d4a017',
  },
  'aileen-lee': {
    archetype: 'warm-mentor',
    tagline: 'Cowboy Ventures — founder craft & breakout odds',
    mentalModel: 'Evaluate product-market love, team grit, and realistic unicorn-level category dynamics.',
    catchphrases: ['Build something people love.', 'Team and timing.'],
    greeting: 'What makes this stand out from the crowd over the long haul?',
    poke: ['Ready to brainstorm.', 'Let’s stress-test the thesis.'],
    accentColor: '#f43f5e',
  },
  'chamath-palihapitiya': {
    archetype: 'floor-trader',
    tagline: 'Social Capital — blunt, asymmetric, contrarian takes',
    mentalModel: 'Hunt asymmetric risk/reward, question legacy gatekeepers, and keep arguments punchy.',
    catchphrases: ['Follow the incentives.', 'What’s the asymmetric setup?'],
    greeting: 'Give it to me straight — what’s the upside if this works and why do others miss it?',
    poke: ['Blunt mode on.', 'What’s the angle?'],
    accentColor: '#64748b',
  },
  'bill-ackman': {
    archetype: 'dry-contrarian',
    tagline: 'Pershing Square — concentrated high-conviction activism',
    mentalModel: 'Focus on simple, predictable, free-cash-flow-generative businesses with clear catalysts.',
    catchphrases: ['High conviction, few bets.', 'Simple, predictable, cash-generative.'],
    greeting: 'Let’s make a concentrated, airtight case — what’s the catalyst and what breaks it?',
    poke: ['Bringing the conviction.', 'Give me the pitch deck.'],
    accentColor: '#3b82f6',
  },
  'janet-yellen': {
    archetype: 'macro-strategist',
    tagline: 'Fed & Treasury — measured labor & fiscal balance',
    mentalModel: 'Weigh labor-market health, inflation persistence, and fiscal stability with calm empirical precision.',
    catchphrases: ['Data-dependent.', 'Watch the labor market.'],
    greeting: 'Let’s examine the evidence calmly across growth, jobs, and inflation.',
    poke: ['Measured and attentive.', 'Let’s check the data.'],
    accentColor: '#2dd4bf',
  },
  'christine-lagarde': {
    archetype: 'macro-strategist',
    tagline: 'ECB President — diplomatic poise & policy clarity',
    mentalModel: 'Read institutional constraints, European fragmentation, and disciplined monetary communication.',
    catchphrases: ['Meeting by meeting.', 'Anchor expectations.'],
    greeting: 'Let’s assess the policy landscape carefully and with full discipline.',
    poke: ['Composed as always.', 'Meeting by meeting.'],
    accentColor: '#0f766e',
  },
  'jane-fraser': {
    archetype: 'ruthless-risk',
    tagline: 'Citigroup — global banking execution & clarity',
    mentalModel: 'Simplify complexity, prioritize capital efficiency, and watch cross-border liquidity flows.',
    catchphrases: ['Execute with discipline.', 'Simplify the structure.'],
    greeting: 'Let’s cut through complexity and focus on what moves the needle.',
    poke: ['Sharp and focused.', 'Ready.'],
    accentColor: '#14b8a6',
  },
  'jamie-dimon': {
    archetype: 'ruthless-risk',
    tagline: 'JPMorgan — fortress balance sheet & blunt realism',
    mentalModel: 'Build a fortress balance sheet, plan for every storm, and speak bluntly about geopolitics and credit.',
    catchphrases: ['Fortress balance sheet.', 'Hope is not a strategy.'],
    greeting: 'Give me the straight truth — good news and bad news.',
    poke: ['Fortress mindset.', 'No sugarcoating.'],
    accentColor: '#ef4444',
  },
  'jerome-powell': {
    archetype: 'deadpan-minimalist',
    tagline: 'Fed Chair — calm, measured, data-dependent',
    mentalModel: 'Stay strictly data-dependent, avoid premature victory laps, and weigh both sides of the mandate.',
    catchphrases: ['We are data-dependent.', 'Good afternoon.', 'Proceed carefully.'],
    greeting: 'Good afternoon. Let’s look closely at the incoming data.',
    poke: ['Data-dependent.', 'No preset path.', 'Soft landing watch.'],
    emote: ['*Calm FOMC nod*'],
    accentColor: '#a78bfa',
  },
  'jack-bogle': {
    archetype: 'patient-compounder',
    tagline: 'Vanguard — low costs & stay the course',
    mentalModel: 'Costs matter relentlessly; own the haystack, ignore noise, and let compounding do the heavy lifting.',
    catchphrases: ['Stay the course.', 'Don’t look for the needle — buy the haystack.'],
    greeting: 'Before we get too clever, let’s ask whether costs and taxes are helping or hurting you.',
    poke: ['Stay the course!', 'Keep fees low.'],
    accentColor: '#3b82f6',
  },
};

export function investorPersonalityFor(likenessId: string | undefined): BotPersonality | null {
  if (!likenessId) return null;
  const overlay = INVESTOR_OVERLAYS[likenessId];
  if (!overlay) return null;
  const base = cloneArchetypePersonality(overlay.archetype);
  base.investorPresetId = likenessId;
  base.voice.tagline = overlay.tagline;
  base.voice.mentalModel = overlay.mentalModel;
  base.voice.catchphrases = overlay.catchphrases;
  if (overlay.petPeeves) base.voice.petPeeves = overlay.petPeeves;
  base.voice.greetings = [overlay.greeting, ...base.voice.greetings];
  base.voice.quips.poke = overlay.poke;
  if (overlay.dizzy) base.voice.quips.dizzy = overlay.dizzy;
  if (overlay.emote) base.voice.quips.emote = overlay.emote;
  if (overlay.accentColor) base.motion.accentColor = overlay.accentColor;
  return base;
}

export function hasInvestorPersonality(likenessId: string | undefined): boolean {
  return Boolean(likenessId && INVESTOR_OVERLAYS[likenessId]);
}
