export type ModelPrediction = Readonly<{ model: string; label: string; confidence: number }>;

export function compareShadowPrediction(
  production: ModelPrediction,
  shadow: ModelPrediction,
  groundTruth?: string,
) {
  return {
    production,
    shadow,
    shadowOnly: true as const,
    agreement: production.label === shadow.label,
    ...(groundTruth === undefined ? {} : { groundTruth }),
  };
}
