// events.EventEmitterAsyncResource, after lib/events.js: a part (see runtime_parts.rs).
(() => {
  class EventEmitterReferencingAsyncResource extends __AsyncResource {
    #emitter;
    constructor(emitter, type, options) {
      super(type, options);
      this.#emitter = emitter;
    }
    get eventEmitter() { return this.#emitter; }
  }
  const checkName = (name) => { if (typeof name !== 'string') throw __usageTypeError('options.name', 'property', 'string', name); };
  const emit = __EventEmitter.prototype.emit;
  class EventEmitterAsyncResource extends __EventEmitter {
    #resource;
    constructor(options = undefined) {
      const given = typeof options === 'string' ? { name: options } : options;
      if (new.target === EventEmitterAsyncResource) checkName(given?.name);
      super(given);
      this.#resource = new EventEmitterReferencingAsyncResource(this, given?.name || new.target.name, given);
    }
    emit(event, ...args) { return this.#resource.runInAsyncScope(emit, this, event, ...args); }
    emitDestroy() { this.#resource.emitDestroy(); }
    get asyncId() { return this.#resource.asyncId(); }
    get triggerAsyncId() { return this.#resource.triggerAsyncId(); }
    get asyncResource() { return this.#resource; }
  }
  return { EventEmitterAsyncResource };
})()
