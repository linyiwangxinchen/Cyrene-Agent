import { parentPort } from "node:worker_threads";
import { openLocalModel, type InferenceOutput, type LocalInput, type LocalTask } from "./local-transformer-runtime";

export interface ModelHandle { id: number; task: LocalTask; modelDir: string }
export type LocalRequest = ModelHandle & ({ op: "open" | "dispose" } | { op: "run"; input: LocalInput });
export interface LocalResponse { output?: InferenceOutput; error?: string; empty: boolean }

const models = new Map<number, Awaited<ReturnType<typeof openLocalModel>>>();

// The client posts one request at a time, including load and disposal. Every run
// carries the model identity so that an unexpected worker exit is recoverable.
async function handle(request: LocalRequest): Promise<InferenceOutput | undefined> {
  const { id, task, modelDir } = request;
  let model = models.get(id);
  if (request.op === "dispose") {
    models.delete(id);
    await model?.dispose();
    return;
  }
  if (!model) {
    model = await openLocalModel(task, modelDir);
    models.set(id, model);
  }
  if (request.op === "run") return model.run(request.input);
}

async function respond(request: LocalRequest): Promise<LocalResponse> {
  try {
    const output = await handle(request);
    return { output, empty: models.size === 0 };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause), empty: models.size === 0 };
  }
}

if (parentPort) {
  const port = parentPort;
  port.on("message", async request => port.postMessage(await respond(request)));
} else if (process.send) {
  process.on("disconnect", () => process.exit(0));
  process.on("message", async (request: LocalRequest) => {
    const result = await respond(request);
    if (process.connected) process.send?.(result);
  });
} else {
  throw new Error("Local inference requires a worker");
}
