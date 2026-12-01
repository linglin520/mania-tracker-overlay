import { analyzePatternFromText } from './upstream/patterns/service.js';

export function analyzePatterns(osuText, rate = 1) {
  const { report } = analyzePatternFromText(osuText, rate);
  // /mapview keeps each group where it first appears in the importance-ordered report.
  const groups = new Map();
  for (const { Pattern: name, Amount: amount, SpecificTypes: types } of report.Clusters) {
    if (!groups.has(name)) groups.set(name, { amount: 0, weightedTypes: new Map() });
    const group = groups.get(name);
    group.amount += amount;
    for (const [type, share] of types) {
      const weightedAmount = group.weightedTypes.get(type) ?? 0;
      group.weightedTypes.set(type, weightedAmount + share * amount);
    }
  }

  const clusters = Array.from(groups.entries()).slice(0, 5).map(([name, { amount, weightedTypes }]) => {
    const total = amount > 0 ? amount : 1;
    const types = Array.from(weightedTypes, ([name, weightedAmount]) => ({
      name,
      share: weightedAmount / total,
    })).sort((a, b) => b.share - a.share);
    return { name, amount, types };
  });
  return { modeTag: report.ModeTag, clusters };
}
