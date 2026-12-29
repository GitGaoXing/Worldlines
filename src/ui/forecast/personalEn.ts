// personalEn.ts — 个人面板“该盯的读数”的英文。中文正本、取舍规则和排序在 forecast/personal.ts 的 signpostsFor；
// 这里只按 id 换文字，数字从同样的来源取。改那边的说明时一起改这里。

import { CATS, WORKERS_PER_ROBOT } from '../../data/priors';
import { LAB_REVENUE_LIKELIHOOD_ANCHOR, LAB_REVENUE_START_USD, RD_SPEEDUP_2026 } from '../../data/observations';
import { startCogShare } from '../../forecast/calibrate';
import type { PersonalView, SignpostAdvice } from '../../forecast/personal';

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const billions = (usd: number): string => `$${Math.round(usd / 1e9).toLocaleString('en-US')} billion`;

function textEn(id: string, mix: readonly number[]): { title: string; why: string } | null {
  let cog = 0, phys = 0;
  CATS.forEach((c, j) => { if (c.phys) phys += mix[j]; else cog += mix[j]; });
  const slow = mix[2] + mix[3];
  const lagRemote = CATS[0].lag;
  switch (id) {
    case 'horizon': return {
      title: 'The time horizon and how fast it doubles (METR’s evaluation reports and system cards)',
      why: `About ${pct(cog)} of your tasks are cognitive. The thresholds for cognitive work depend on AI research automation (AR) and full cognitive ability (AGI). The doubling time of the time horizon is the most direct and most telling public reading of how fast capability grows (public models trail those inside the labs, so it looks slower when labs hold models back). Worldlines with a short doubling time in 2027 generally reach AR earlier. The most direct reading of the distance to the AR threshold is the AL4+ share in Anthropic’s R&D automation index.`,
    };
    case 'revenue': return {
      title: 'Annualized revenue of the leading labs',
      why: `There are no direct statistics on how much cognitive work has actually been displaced, so the model uses the annualized revenue of OpenAI and Anthropic as a proxy (about ${(startCogShare() * 100).toFixed(1)}% displaced at the start corresponds to about ${billions(LAB_REVENUE_START_USD)}). It measures what is already in use, so it lags capability readings but is closer to whether your work is really being replaced. In the model, deployment of cognitive work follows a diffusion curve: while the share in use is low, growth comes mainly from peers who already use it, so it starts slowly and speeds up. In reality, revenue has grown much faster over the past two years than surveys of use (revenue per unit of displaced work has multiplied several times a year). Deployment may be faster than surveys show, or much of the revenue may be spending that does not yet replace labor. The model assumes revenue per unit rises over time at an uncertain rate, so revenue is a very weak reading for now: it moves the conclusion only when it is far from expected, and only the latest one is used. Measure it the same way as the anchor: OpenAI as it reports it (excluding resale by cloud partners) plus Anthropic’s run-rate. The anchor is about ${billions(LAB_REVENUE_LIKELIHOOD_ANCHOR.value)} (around October 2026). It is lower than the figure above because it uses OpenAI’s own reporting rather than the number converted to match Anthropic’s method.`,
    };
    case 'speedup': return {
      title: 'How much R&D is sped up inside the labs',
      why: `The R&D speedup determines how fast capability grows after AR, and so how long cognitive work takes to go from “AI can do it” to “more than half displaced”. For now there are only scattered third-party assessments (about ${RD_SPEEDUP_2026}× at the start), and they do not all measure the same thing.`,
    };
    case 'robots': return {
      title: 'General-purpose robots: shipments per year and total stock',
      why: `About ${pct(phys)} of your tasks are physical. Besides the capability threshold, the number of robots caps how much physical work can be displaced: one robot stands in for about ${WORKERS_PER_ROBOT} workers, and without enough of them no amount of capability will do. Growth in shipments is the main reading for the physical timeline.`,
    };
    case 'deployment': return {
      title: 'Deployment lag: licensing, regulation and liability rules',
      why: `About ${pct(slow)} of your tasks are in-person and relational, or licensed and accountable. In the model their deployment lags are ${(CATS[2].lag / lagRemote).toFixed(1)} and ${(CATS[3].lag / lagRemote).toFixed(1)} times that of remote routine cognitive work: once the capability is there, institutions, liability and trust still have to catch up. Cognitive deployment also follows a diffusion curve: the lower the share in use relative to what AI can do, the slower it catches up, and it only speeds up noticeably once many peers use it. Watch for changes in licensing and regulation and for cases where AI actually takes on this kind of work, not just capability readings.`,
    };
    default: return null;
  }
}

export function signpostsEn(view: Pick<PersonalView, 'mix' | 'signposts'>): SignpostAdvice[] {
  return view.signposts.map((s) => ({ ...s, ...textEn(s.id, view.mix) }));
}
