// FormData as Node 22's: values are strings or Files (a Blob is stored as a File named "blob", or
// as the filename given), entries keep their order, and `set` replaces the first entry of a name.
if (typeof globalThis.FormData === 'undefined') {
  const required = (method, given, needed) => {
    if (given < needed) throw new TypeError(`FormData.${method}: ${needed} argument${needed === 1 ? '' : 's'} required, but only ${given} found.`);
  };
  const fileOf = (blob, filename) => {
    const isFile = blob instanceof globalThis.File;
    if (isFile && filename === undefined) return blob;
    const name = filename === undefined ? 'blob' : String(filename);
    return new globalThis.File([blob], name, { type: blob.type, lastModified: isFile ? blob.lastModified : undefined });
  };
  const entryValue = (method, args) => {
    const [, value, filename] = args;
    if (value instanceof globalThis.Blob) return fileOf(value, filename);
    if (args.length > 2) throw new TypeError(`FormData.${method}: Expected value ("${value}") to be an instance of Blob.`);
    return String(value);
  };
  // In a DOM environment `new FormData(form)` collects the form's controls, as a browser does.
  const controlType = (control) => String(control.getAttribute?.('type') || control.type || 'text').toLowerCase();
  const selectValues = (control) => {
    const options = control.querySelectorAll ? [...control.querySelectorAll('option')] : [];
    const selected = options.filter((option) => option.selected && !option.disabled).map((option) => option.value ?? option.textContent ?? '');
    if (selected.length > 0) return selected;
    return control.value !== undefined && control.value !== '' ? [control.value] : [];
  };
  const inputValues = (control) => {
    const type = controlType(control);
    if (['submit', 'button', 'reset', 'image'].includes(type)) return [];
    const checkable = type === 'checkbox' || type === 'radio';
    if (checkable && !control.checked) return [];
    return [control.value ?? (checkable ? 'on' : '')];
  };
  const controlValues = {
    SELECT: selectValues,
    INPUT: inputValues,
    TEXTAREA: (control) => [control.value ?? control.textContent ?? ''],
  };
  const appendControl = (data, control) => {
    const name = control.getAttribute ? control.getAttribute('name') : control.name;
    if (!name || control.disabled) return;
    const valuesOf = controlValues[(control.tagName || '').toUpperCase()];
    for (const value of valuesOf ? valuesOf(control) : []) data.append(name, value);
  };
  const appendForm = (data, form) => {
    if (typeof form?.querySelectorAll !== 'function') throw new TypeError('FormData constructor: Argument 1 could not be converted to: undefined.');
    for (const control of form.querySelectorAll('input, select, textarea')) appendControl(data, control);
  };
  globalThis.FormData = class FormData {
    #entries = [];
    constructor(form = undefined) {
      __fetchMarkUncloneable(this);
      if (form !== undefined) appendForm(this, form);
    }
    append(name, value) {
      required('append', arguments.length, 2);
      this.#entries.push([String(name), entryValue('append', arguments)]);
    }
    set(name, value) {
      required('set', arguments.length, 2);
      const key = String(name), entry = [key, entryValue('set', arguments)];
      const index = this.#entries.findIndex((item) => item[0] === key);
      if (index < 0) { this.#entries.push(entry); return; }
      this.#entries[index] = entry;
      this.#entries = this.#entries.filter((item, at) => item[0] !== key || at === index);
    }
    get(name) {
      required('get', arguments.length, 1);
      const entry = this.#entries.find((item) => item[0] === String(name));
      return entry ? entry[1] : null;
    }
    getAll(name) {
      required('getAll', arguments.length, 1);
      return this.#entries.filter((item) => item[0] === String(name)).map((item) => item[1]);
    }
    has(name) {
      required('has', arguments.length, 1);
      return this.#entries.some((item) => item[0] === String(name));
    }
    delete(name) {
      required('delete', arguments.length, 1);
      this.#entries = this.#entries.filter((item) => item[0] !== String(name));
    }
    *entries() { for (const [name, value] of [...this.#entries]) yield [name, value]; }
    *keys() { for (const [name] of this.entries()) yield name; }
    *values() { for (const [, value] of this.entries()) yield value; }
    forEach(callback, thisArg = undefined) {
      required('forEach', arguments.length, 1);
      if (typeof callback !== 'function') throw new TypeError("Failed to execute 'forEach' on 'FormData': parameter 1 is not of type 'Function'.");
      for (const [name, value] of this.entries()) callback.call(thisArg, value, name, this);
    }
  };
  Object.defineProperty(globalThis.FormData.prototype, Symbol.iterator, { value: globalThis.FormData.prototype.entries, writable: true, configurable: true });
  Object.defineProperty(globalThis.FormData.prototype, Symbol.toStringTag, { value: 'FormData', configurable: true });
}
