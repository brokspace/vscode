// Brokspace for VS Code. SPDX-License-Identifier: MIT

/** A long task shown where the person is looking: what it is, its latest line and how far it got. */
export interface TaskDetail {
    title: string;
    /** brok's latest line, or empty before it prints one. */
    text: string;
    /** `[3/6]` in brok's output: the step and the number of steps. */
    step?: number;
    total?: number;
    /** 0 to 100, for a download: the bar follows it instead of the steps. */
    percent?: number;
    /** Whether the person can stop it. */
    cancellable: boolean;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: this is what removes terminal control codes.
const CONTROL = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0008\u000b-\u001f\u007f]/g;
const STEP = /\[(\d{1,3})\/(\d{1,3})\]/;
const MAX_LINE = 140;

/** The step of a line that starts one (`[3/6] Semantic search`). */
export function stepProgress(line: string): { step: number; total: number } | undefined {
    const match = STEP.exec(line);
    if (!match) {
        return undefined;
    }
    const [step, total] = [Number(match[1]), Number(match[2])];
    return total > 0 && step >= 1 && step <= total ? { step, total } : undefined;
}

/** A line of output as one line of text: no terminal codes, short. */
export function tidy(line: string): string {
    const text = line.replace(CONTROL, '').trim();
    return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1)}…` : text;
}

/** The task after another line of output: the text is the latest, the step the latest one seen. */
export function withLine(task: TaskDetail, line: string): TaskDetail {
    const text = tidy(line);
    if (!text) {
        return task;
    }
    const found = stepProgress(text);
    return { ...task, text, ...(found ?? {}) };
}
