// fixture.ts — 组件样例页的示意数据：原型 2026-12-05 的一次真实运行结果（prototype/forecast_v0.json）。
// 推演报告页不用它，报告页的数全部来自浏览器里的实时推演。

import json from '../../../prototype/forecast_v0.json';
import { T0, T_END } from '../../data/priors';
import { fromForecastJson, type ForecastJsonLike } from '../forecast/adapter';

export const FIXTURE_REPORT = fromForecastJson(json as unknown as ForecastJsonLike, {
  t0: T0,
  tEnd: T_END,
  source: '原型 world_v0.mjs，2026-12-05 运行（v0 样例）',
});
