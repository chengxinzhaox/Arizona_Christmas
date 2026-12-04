type Listener = (version: number) => void;

/**
 * Tells connected browsers that something changed. It only ever carries a version number;
 * each browser then asks for the view it is allowed to see.
 */
export class Hub {
  // Starting from the clock keeps versions increasing across restarts.
  private version = Date.now();
  private listeners = new Set<Listener>();
  private scheduled = false;

  get current(): number {
    return this.version;
  }

  get connections(): number {
    return this.listeners.size;
  }

  bump = (): void => {
    this.version += 1;
    if (this.scheduled) return;
    // Several changes in one turn (a transaction, a burst of uploads) become one notification.
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      for (const listener of this.listeners) listener(this.version);
    });
  };

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
