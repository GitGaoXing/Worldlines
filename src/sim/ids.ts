// ids.ts — 全局共用的标识符和小类型。没有依赖，任何模块都可以引用（运行时也安全，不会形成循环）。

/** 法律实体（各有现金池和股东）。Terafab 是合资项目，不是单独的实体。 */
export const ENTITY_IDS = ['tesla', 'spacex', 'neuralink', 'boring'] as const;
export type EntityId = (typeof ENTITY_IDS)[number];
/** 上市公司（能增发、发债）。Neuralink、Boring 只能私募。 */
export type PublicEntityId = 'tesla' | 'spacex';
/** 现金池：未合并时每个实体一个；合并后 Tesla 与 SpaceX 共用 'group'。 */
export const POOL_IDS = ['tesla', 'spacex', 'neuralink', 'boring', 'group'] as const;
export type PoolId = (typeof POOL_IDS)[number];

export const ENTITY_LABELS: Readonly<Record<EntityId, string>> = {
  tesla: 'Tesla', spacex: 'SpaceX', neuralink: 'Neuralink', boring: 'Boring',
};

/** 八个经营单元（PLAN「公司矩阵」）。 */
export const UNIT_IDS = ['launch', 'starlink', 'grok', 'auto', 'optimus', 'terafab', 'neuralink', 'boring'] as const;
export type UnitId = (typeof UNIT_IDS)[number];

export const UNIT_LABELS: Readonly<Record<UnitId, string>> = {
  launch: 'SpaceX 发射', starlink: 'Starlink', grok: 'Grok', auto: 'Tesla',
  optimus: 'Optimus', terafab: 'Terafab', neuralink: 'Neuralink', boring: 'The Boring Company',
};

/** 经营单元归属的法律实体（Terafab 的出资比例见 balance.TERAFAB_TESLA_SHARE；这里记账用主出资方）。 */
export const UNIT_ENTITY: Readonly<Record<UnitId, EntityId>> = {
  launch: 'spacex', starlink: 'spacex', grok: 'spacex', auto: 'tesla',
  optimus: 'tesla', terafab: 'tesla', neuralink: 'neuralink', boring: 'boring',
};

/** 集团层面的约束（瓶颈提示）。顺序也是并列时的优先级。 */
export const GROUP_CONSTRAINTS = ['cash', 'chips', 'power', 'launch', 'labour'] as const;
export type GroupConstraint = (typeof GROUP_CONSTRAINTS)[number];

export const GROUP_CONSTRAINT_LABELS: Readonly<Record<GroupConstraint, string>> = {
  cash: '资金', chips: '芯片', power: '电力', launch: '发射', labour: '人手',
};

/**
 * 一种约束的压力读数：需求与供给，单位由约束决定（资金 美元/日、芯片 W/年、电力 W、发射 kg/年、人手 人年/年）。
 * 每个拥有约束的模块每天更新自己切片里的 Pressure；bottleneck.ts 只读。
 * 利用率 = demand / supply；supply = 0 且 demand > 0 视为卡死。
 */
export interface Pressure {
  demand: number;
  supply: number;
}

export function makePressure(): Pressure {
  return { demand: 0, supply: 0 };
}
