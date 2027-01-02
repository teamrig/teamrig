import type { LineRequest, ProcessRequest, RequestSource } from '../delivery/process-request.ts';

/** A request source a spec answers from `answer`, counting its reads; `fails` throws instead at the reads it names (1 the first). */
export class ScriptedRequests implements RequestSource {
  reads = 0;
  private readonly answer: (request: ProcessRequest, read: number) => LineRequest;
  private readonly fails: ReadonlyMap<number, Error>;

  constructor(answer: (request: ProcessRequest, read: number) => LineRequest, fails: ReadonlyMap<number, Error> = new Map()) {
    this.answer = answer;
    this.fails = fails;
  }

  async current(request: ProcessRequest): Promise<LineRequest> {
    this.reads += 1;
    const failure = this.fails.get(this.reads);
    if (failure !== undefined) {
      throw failure;
    }
    return this.answer(request, this.reads);
  }
}
