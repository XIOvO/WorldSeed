/** Pure asynchronous encoding service. Callers select and authorize every text. */
export const EMBEDDING_V1 = "world.embedding.v1";

export interface EmbeddingSpace {
  readonly provider: string;
  readonly model: string;
  readonly revision: string;
  readonly dimensions: number;
}

export interface EmbeddingV1 {
  readonly space: EmbeddingSpace;
  /** One finite nonzero vector per input, in input order. No partial successes or normalization. */
  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly (readonly number[])[]>;
}
