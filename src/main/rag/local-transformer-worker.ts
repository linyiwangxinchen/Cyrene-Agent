import { parentPort } from "node:worker_threads";
import { openLocalModel, type InferenceOutput, type LocalInput, type LocalTask } from "./local-transformer-runtime";

export interface ModelHandle { id: number; task: LocalTask; modelDir: string }
export type LocalRequest = ModelHandle & ({ op: "open" | "dispose" } | { op: "run"; input: LocalInput });
export interface LocalResponse { output?: InferenceOutput; error?: string; empty: boolean }

const port = parentPort;
if (!port) throw new Error("Local inference requires a worker");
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

port.on("message", async (request: LocalRequest) => {
  let output: InferenceOutput | undefined;
  let error: string | undefined;
  try { output = await handle(request); }
  catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  port.postMessage({ output, error, empty: models.size === 0 } satisfies LocalResponse);
});
