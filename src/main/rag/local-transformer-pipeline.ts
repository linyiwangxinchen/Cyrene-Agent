import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { InferenceOutput, LocalInput, LocalTask } from "./local-transformer-runtime";
import type { LocalRequest, LocalResponse } from "./local-transformer-worker";

export interface LocalModelPipeline {
  run(input: LocalInput): Promise<InferenceOutput>;
  dispose(): Promise<void>;
}

type InferenceWorker = Worker | ChildProcess;

export function startInferenceWorker(file = path.join(__dirname, "local-transformer-worker.js")): InferenceWorker {
  // The Linux ONNX 1.14 binding fails to register in a second worker thread
  // after unloading the first. A new process also releases all native memory
  // when the last model is disabled. Advanced IPC preserves Float32Array.
  if (process.platform === "linux" && !process.versions.electron) {
    return fork(file, [], {
      execArgv: [], serialization: "advanced", stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
  }
  return new Worker(file, { execArgv: [] });
}

function idle(worker: InferenceWorker): void {
  worker.unref();
  if ("channel" in worker) worker.channel?.unref();
}

// onnxruntime-node 1.14 schedules a synchronous native call on nextTick.
// One worker keeps it off Electron's event loop. Serializing here also prevents
// two independent sessions from using their entire CPU budgets at once.
export class LocalInferenceClient {
  private worker?: InferenceWorker;
  private queue: Promise<void> = Promise.resolve();
  private pending?: { resolve(output?: InferenceOutput): void; reject(error: Error): void };

  constructor(private readonly start: () => InferenceWorker = startInferenceWorker) {}

  private fail(worker: InferenceWorker, error: Error): void {
    if (this.worker !== worker) return;
    // A failed IPC write can precede the exit event. Never dispatch the next
    // queued request to the broken connection, or replay a failed inference.
    this.worker = undefined;
    if ("send" in worker && worker.connected) worker.disconnect();
    this.pending?.reject(error);
    this.pending = undefined;
  }

  private connect(): InferenceWorker {
    const worker = this.start();
    this.worker = worker;
    const fail = (error: Error) => this.fail(worker, error);
    worker.on("error", fail);
    worker.on("exit", code => fail(new Error(`本地模型推理已退出（${code}）`)));
    if ("send" in worker) worker.on("disconnect", () => fail(new Error("本地模型连接已断开")));
    worker.on("message", ({ output, error, empty }: LocalResponse) => {
      if (this.worker !== worker || !this.pending) return;
      const pending = this.pending;
      this.pending = undefined;
      idle(worker);
      if (empty) {
        this.worker = undefined;
        if ("terminate" in worker) void worker.terminate();
        else if (worker.connected) worker.disconnect();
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
        try {
          if ("postMessage" in worker) worker.postMessage(message);
          else {
            worker.channel?.ref();
            worker.send(message, error => {
              if (error && this.pending?.reject === reject) this.fail(worker, error);
            });
          }
        } catch (error) {
          if ("send" in worker) this.fail(worker, error instanceof Error ? error : new Error(String(error)));
          else {
            this.pending = undefined;
            idle(worker);
            reject(error);
          }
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
