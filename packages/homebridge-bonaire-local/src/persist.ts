/** Small JSON state file with debounced, atomic writes. */
import fs from 'node:fs';
import path from 'node:path';

export class JsonStore<T extends object> {
  private value: T;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    readonly file: string,
    defaults: T,
    private readonly delayMs = 500,
  ) {
    this.value = { ...defaults, ...this.read() };
  }

  get(): T {
    return this.value;
  }

  update(patch: Partial<T>): T {
    this.value = { ...this.value, ...patch };
    this.schedule();
    return this.value;
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.value, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delayMs);
    this.timer.unref?.();
  }

  private read(): Partial<T> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<T>;
    } catch {
      return {};
    }
  }
}
