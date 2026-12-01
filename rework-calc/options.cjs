'use strict';

function normalizeReworkOptions(rate, options = {}) {
  if (!Number.isFinite(rate) || rate < 0.25 || rate > 3 || Math.round(rate * 1000) / 1000 !== rate) {
    throw new Error('倍速须在 0.25× 到 3× 之间，最多三位小数。');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Rework 计算参数无效。');
  }
  const { od = null, conversion = null } = options;
  if (od !== null && od !== 'HR' && od !== 'EZ' && (!Number.isFinite(od) || od < -15 || od > 15)) {
    throw new Error('OD 须使用谱面 OD、HR、EZ 或 −15 到 15 之间的数值。');
  }
  if (conversion !== null && conversion !== 'IN' && conversion !== 'HO') {
    throw new Error('谱面转换仅支持 IN 或 HO。');
  }
  return { od: od === 0 ? 0 : od, conversion };
}

function getEffectiveOd(baseOd, od) {
  if (Number.isFinite(od)) return od;
  if (!Number.isFinite(baseOd)) return null;
  if (od === 'HR') return 6.462 + 0.715 * baseOd;
  if (od === 'EZ') return -20.761 + 2.566 * baseOd;
  return baseOd;
}

module.exports = { normalizeReworkOptions, getEffectiveOd };
