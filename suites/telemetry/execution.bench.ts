import { Injectable } from '@axisparkjs/di';
import { ExecutionEngine, type ExecutionInstrumentation } from '@axisparkjs/engine';
import { ExecutionTelemetry, HttpRequestStates, TelemetrySignals } from '@axisparkjs/telemetry';
import { context, metrics, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { BatchSpanProcessor, TracerProvider, type ReadableSpan, type SpanExporter } from '@opentelemetry/sdk-trace';
import { createAppWithContext } from '../../fixtures/app';
import { BenchExecutor, Input } from '../../fixtures/engine';
import { defineSuite } from '../../runner/define-suite';

/** Exports nothing: the suite measures the work of the application, not the one of an exporter. */
class DiscardSpanExporter implements SpanExporter {
    exported = 0;

    export(spans: ReadableSpan[], done: (result: { code: number }) => void): void {
        this.exported += spans.length;
        done({ code: 0 });
    }

    async shutdown(): Promise<void> {}
}

/** An OpenTelemetry SDK as an application registers it: spans in batches, and metrics read every minute. */
class BenchTelemetry {
    readonly spans = new DiscardSpanExporter();
    readonly tracerProvider = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter: this.spans })] });
    readonly reader = new PeriodicExportingMetricReader({ exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE), exportIntervalMillis: 60_000 });
    readonly meterProvider = new MeterProvider({ readers: [this.reader] });

    register(): this {
        context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
        trace.setGlobalTracerProvider(this.tracerProvider);
        metrics.setGlobalMeterProvider(this.meterProvider);
        return this;
    }

    async durations(): Promise<number> {
        const { resourceMetrics } = await this.reader.collect();
        const metric = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics).find((item) => item.descriptor.name === 'axispark.execution.duration');
        return metric?.dataPoints.length ?? 0;
    }

    async shutdown(): Promise<void> {
        await this.tracerProvider.shutdown();
        await this.meterProvider.shutdown();
        trace.disable();
        metrics.disable();
        context.disable();
    }
}

@Injectable()
class OrderHandler {
    create(@Input() input: { id: number }) {
        return { id: input.id, status: 'created' };
    }
}

const order = { id: 7 };

interface Ctx {
    executor: BenchExecutor;
    telemetry: BenchTelemetry;
    instrumentation: ExecutionInstrumentation;
}

/**
 * The engine keeps one instrumentation, global to the process: each task sets the one it measures before the execution
 * (an assignment). It is the one that `TelemetryPlugin` registers, built with the same exported classes.
 */
function instrument(instrumentation?: ExecutionInstrumentation): void {
    ExecutionEngine.registerInstrumentation(instrumentation);
}

export default defineSuite<Ctx>({
    package: '@axisparkjs/telemetry',
    id: 'telemetry.execution',
    version: 1,
    tier: 'micro',
    description: 'Executes a handler through the engine with the span and the duration histogram of the TelemetryPlugin (OpenTelemetry SDK, spans in batches), and without them.',
    baseline: 'raw-execution',
    setup: async () => {
        const telemetry = new BenchTelemetry().register();
        const instrumentation = new ExecutionTelemetry(new TelemetrySignals(trace.getTracer('bench'), metrics.getMeter('bench')), new HttpRequestStates());
        instrument(instrumentation);
        const { app, context: appContext } = createAppWithContext();
        await app.init();
        const executor = await BenchExecutor.create(app, appContext.container);

        // The execution records one span and one duration, and the result of the handler does not change.
        const result = (await executor.execute(OrderHandler, 'create', order)) as { status?: string };
        if (result?.status !== 'created') throw new Error(`Unexpected result: ${JSON.stringify(result)}`);
        await telemetry.tracerProvider.forceFlush();
        if (telemetry.spans.exported !== 1) throw new Error(`Expected 1 span, got ${telemetry.spans.exported}`);
        if ((await telemetry.durations()) !== 1) throw new Error('The duration of the execution was not recorded');
        return { executor, telemetry, instrumentation };
    },
    tasks: {
        execution: (ctx) => {
            instrument(ctx.instrumentation);
            return ctx.executor.execute(OrderHandler, 'create', order);
        },
        'raw-execution': (ctx) => {
            instrument(undefined);
            return ctx.executor.execute(OrderHandler, 'create', order);
        }
    },
    teardown: async (ctx) => {
        instrument(undefined);
        await ctx.executor.destroy();
        await ctx.telemetry.shutdown();
    }
});
