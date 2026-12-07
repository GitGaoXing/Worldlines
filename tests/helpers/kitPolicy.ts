// 测试用的驱动策略 kitPolicy：阶段三回到 M4-I-b 以前的默认策略（阶段一、二与默认策略逐位相同）。
// m4-invariants.test.ts 与 m4-moon-assembly.test.ts 共用（原来各写了逐行相同的一份，G7 抽出）。
//
//   去掉 I-b 的月面行动（月面与整流天线立项、SPS 年建造量、月面 Optimus 部署）：I-b 的默认策略进阶段三的第一次询问就自己立基地与产线
//   （测试再立基地会被“已经在建”拒绝），并把月面物料先给 SPS，计算套件就不造了；
//   卫星年产跟到产线能力（I-b 以前的规则；I-b 改成跟着发射走，进阶段三时整星积压大就停产，发射压力读数跟着变，发射异常的应对与
//   之后的轨迹都不同）。
// 用它的测试测的是 K 的计算套件装配与两条质量链，月面设施由测试自己摆，物料全给计算套件。

import type { ProjectTemplateId } from '../../src/data/balance';
import { defaultPolicy, type Policy } from '../../src/sim/policy';

const LUNAR_TEMPLATES: ReadonlySet<string> = new Set<ProjectTemplateId>([
  'lunarBase', 'lunarSolarField', 'regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant', 'massDriver', 'lunarShelterTunnel',
  'lunarStorage', 'rectenna',
]);

export const kitPolicy: Policy = (s) => {
  const out = defaultPolicy(s);
  if (s.phase.current < 3) return out;
  const keep = out.filter((a) => a.type !== 'setSpsBuildRate' && a.type !== 'setOptimusDeployment' && a.type !== 'setSatelliteProduction'
    && !(a.type === 'startProject' && LUNAR_TEMPLATES.has(a.template)));
  const o = s.orbital;
  if (o.lineCapacityPerYear > 0 && o.productionPerYear < o.lineCapacityPerYear) keep.push({ type: 'setSatelliteProduction', perYear: o.lineCapacityPerYear });
  return keep;
};
