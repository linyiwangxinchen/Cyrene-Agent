import path from "node:path";
import { Worker } from "node:worker_threads";
import type { InferenceOutput, LocalInput, LocalTask } from "./local-transformer-runtime";
import type { LocalRequest, LocalResponse } from "./local-transformer-worker";

export interface LocalModelPipeline {
  run(input: LocalInput): Promise<InferenceOutput>;
  dispose(): Promise<void>;
}

// onnxruntime-node 1.14 schedules a synchronous native call on nextTick.
// One worker keeps it off Electron's event loop. Serializing here also prevents
// two independent sessions from using their entire CPU budgets at once.
export class LocalInferenceClient {
  private worker?: Worker;
  private queue: Promise<void> = Promise.resolve();
  private pending?: { resolve(output?: InferenceOutput): void; reject(error: Error): void };

  constructor(private readonly start = () => new Worker(path.join(__dirname, "local-transformer-worker.js"))) {}

  private connect(): Worker {
    const worker = this.start();
    this.worker = worker;
    const fail = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.pending?.reject(error);
      this.pending = undefined;
    };
    worker.on("error", fail);
    worker.on("exit", code => fail(new Error(`本地模型推理线程已退出（${code}）`)));
    worker.on("message", ({ output, error, empty }: LocalResponse) => {
      if (this.worker !== worker || !this.pending) return;
      const pending = this.pending;
      this.pending = undefined;
      worker.unref();
      if (empty) {
        this.worker = undefined;
        void worker.terminate();
      }
      if (error !== undefined) pending.reject(new Error(error));
      else pending.resolve(output);
    });
    return worker;
  }

  request(message: LocalRequest): Promise<InferenceOutput | undefined> {
    const result = this.queue.then(() => {
      if (!this.worker && message.op === "dispose") return;
      const worker = this.worker ?? this.connect();
      return new Promise<InferenceOutput | undefined>((resolve, reject) => {
        this.pending = { resolve, reject };
        worker.ref();
        try { worker.postMessage(message); }
        catch (error) {
          this.pending = undefined;
          worker.unref();
          reject(error);
        }
      });
    });
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}

const client = new LocalInferenceClient();
let nextId = 0;
export async function loadLocalTransformerPipeline(task: LocalTask, modelDir: string): Promise<LocalModelPipeline> {
  const handle = { task, modelDir, id: ++nextId };
  await client.request({ ...handle, op: "open" });
  let disposed = false;
  return {
    async run(input) {
      if (disposed) throw new Error("本地模型已停用");
      const result = await client.request({ ...handle, op: "run", input });
      if (!result) throw new Error("本地推理未返回结果");
      return result;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await client.request({ ...handle, op: "dispose" });
    },
  };
}
