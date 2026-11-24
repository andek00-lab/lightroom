declare module 'onnxruntime-web' {
  export interface Tensor {
    readonly dims: readonly number[];
    readonly type: string;
    readonly data: Float32Array | Int32Array | Uint8Array | BigInt64Array;
    readonly size: number;
    dispose?: () => void;
  }

  export const Tensor: {
    new (
      type: 'float32' | 'int32' | 'uint8' | 'bool',
      data: Float32Array | Int32Array | Uint8Array,
      dims?: readonly number[]
    ): Tensor;
  };

  export interface InferenceSession {
    readonly inputNames: readonly string[];
    readonly outputNames: readonly string[];
    run(
      feeds: Record<string, Tensor>,
      options?: Record<string, unknown>
    ): Promise<Record<string, Tensor>>;
    release(): Promise<void>;
  }

  export const InferenceSession: {
    create(
      buffer: ArrayBufferLike | Uint8Array | string,
      options?: {
        executionProviders?: string[];
        graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'all';
      }
    ): Promise<InferenceSession>;
  };

  export const env: {
    wasm: {
      wasmPaths?: string | Record<string, string>;
      numThreads?: number;
      simd?: boolean;
      proxy?: boolean;
    };
  };
}

declare module 'onnxruntime-web/webgpu' {
  export * from 'onnxruntime-web';
}
