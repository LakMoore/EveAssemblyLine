import assert from "node:assert/strict";
import test from "node:test";
import { createRequestProfiler } from "./profiling";

void test("rounds repeated timings only after accumulation across all timing APIs", async (context) => {
  let elapsed = 0;
  context.mock.method(performance, "now", () => elapsed);
  context.mock.method(console, "info", () => undefined);
  const environment: unknown = Reflect.get(process.env, "NODE_ENV");
  Reflect.set(process.env, "NODE_ENV", "development");
  try {
    const profiler = createRequestProfiler("precision-test");
    for (let repeat = 0; repeat < 3; repeat += 1) {
      profiler.start("manual");
      elapsed += 0.004;
      profiler.end("manual");
      profiler.measureSync(
        "sync",
        () => {
          elapsed += 0.004;
        },
      );
      await profiler.measure(
        "async",
        () => {
          elapsed += 0.004;
        },
      );
      profiler.measureSync(
        "parent",
        () => {
          profiler.start("child");
          elapsed += 0.004;
          profiler.end("child");
        },
      );
    }
    const repeatedTiming = { totalMS: 0.01, sections: {}, count: 3 };
    assert.deepEqual(
      profiler.finish(),
      {
        totalMS: 0.05,
        sections: {
          manual: repeatedTiming,
          sync: repeatedTiming,
          async: repeatedTiming,
          parent: {
            totalMS: 0.01,
            sections: { child: repeatedTiming },
            count: 3,
          },
        },
      },
    );
  }
  finally {
    if (environment === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", environment);
  }
});

void test("reporting a profile does not round away precision retained for later measurements", (context) => {
  let elapsed = 0;
  context.mock.method(performance, "now", () => elapsed);
  context.mock.method(console, "info", () => undefined);
  const environment: unknown = Reflect.get(process.env, "NODE_ENV");
  Reflect.set(process.env, "NODE_ENV", "development");
  try {
    const profiler = createRequestProfiler("repeated-report-test");
    profiler.measureSync(
      "tiny",
      () => {
        elapsed += 0.004;
      },
    );
    const first = profiler.finish();
    assert.equal(first?.sections.tiny, 0);
    profiler.measureSync(
      "tiny",
      () => {
        elapsed += 0.004;
      },
    );
    assert.deepEqual(
      profiler.finish()?.sections.tiny,
      {
        totalMS: 0.01,
        sections: {},
        count: 2,
      },
    );
    assert.equal(first.sections.tiny, 0);
  }
  finally {
    if (environment === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", environment);
  }
});
