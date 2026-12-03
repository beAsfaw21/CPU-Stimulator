const REGISTER_NAMES = [
  ...Array.from({ length: 22 }, (_, index) => `R${index}`),
  ...Array.from({ length: 9 }, (_, index) => `R${index + 23}`),
  "PC",
  "SP",
];
const REGISTER_INDEX = new Map(REGISTER_NAMES.map((name, index) => [name, index]));
const TWO_OPERAND = new Set(["mov", "ld", "st", "add", "sub", "or", "and", "xor", "cmp"]);
const JUMPS = new Set(["jmp", "rjmp", "breq", "brne", "brlo", "brsh", "brmi", "brpl", "brge", "brlt", "call"]);
const SAMPLES = {
  addition: `; Add 7 and 5. R0 will contain 12.\nmov r0, #7\nmov r1, #5\nadd r0, r1`,
  branching: `; Compare two values and branch when they are equal.\nmov r0, #9\nmov r1, #9\ncmp r0, r1\nbreq equal\nmov r2, #0\njmp done\nequal:\nmov r2, #1\ndone:`,
  fibonacci: `; Calculate a Fibonacci value.\n; Expected result: R2 = 89\nmov r0, #0\nmov r1, #1\nmov r3, #10\n\n.loop:\nmov r2, r0\nadd r2, r1\nmov r0, r1\nmov r1, r2\nsub r3, #1\nbrne .loop`,
  memory: `; Store and load a 16-bit value at address 0x20.\nmov r0, #0x20\nmov r1, #0x1234\nst r0, r1\nld r2, r0`,
  subroutine: `; Call a subroutine and return to the caller.\n; Expected result: R0 = 42 and R1 = 7\ncall double\nmov r1, #7\njmp done\n\ndouble:\nmov r0, #21\nadd r0, r0\nret\n\ndone:`,
};
const $ = (selector) => document.querySelector(selector);
const sourceInput = $("#source");
const changedRegisters = new Set();
const changedMemory = new Set();

function parseImmediate(token, lineNumber) {
  const value = token.trim();
  if (!/^#-?(?:0x[0-9a-f]+|0b[01]+|[0-9]+)$/i.test(value)) {
    throw new Error(`Invalid immediate '${token}' at line ${lineNumber}`);
  }
  const negative = value[1] === "-";
  const digits = value.slice(negative ? 2 : 1);
  let number;
  if (/^0x/i.test(digits)) number = Number.parseInt(digits.slice(2), 16);
  else if (/^0b/i.test(digits)) number = Number.parseInt(digits.slice(2), 2);
  else number = Number.parseInt(digits, 10);
  if (negative) number = -number;
  if (!Number.isSafeInteger(number) || number < -2147483648 || number > 2147483647) {
    throw new Error(`Immediate is out of range at line ${lineNumber}`);
  }
  return number;
}

function parseRegister(token, lineNumber) {
  const name = token.trim().toUpperCase();
  if (!REGISTER_INDEX.has(name)) throw new Error(`Unknown register '${token}' at line ${lineNumber}`);
  return REGISTER_INDEX.get(name);
}

function assemble(source) {
  const lines = source.split(/\r?\n/);
  const labels = new Map();
  const instructions = [];
  let pc = 0;
  const cleanedLines = lines.map((original, index) => {
    let text = original.split(";")[0].trim();
    if (!text) return "";
    const colon = text.indexOf(":");
    if (colon >= 0) {
      const label = text.slice(0, colon).trim();
      if (!label) throw new Error(`Empty label at line ${index + 1}`);
      if (labels.has(label)) throw new Error(`Duplicate label '${label}' at line ${index + 1}`);
      labels.set(label, pc);
      text = text.slice(colon + 1).trim();
    }
    if (text) pc++;
    return text;
  });

  for (let index = 0; index < cleanedLines.length; index++) {
    const text = cleanedLines[index];
    if (!text) continue;
    const tokens = text.split(/[\s,]+/);
    const op = tokens[0].toLowerCase();
    const lineNumber = index + 1;
    const operands = tokens.slice(1);
    const requireCount = (count) => {
      if (operands.length !== count) throw new Error(`${op} requires ${count} operand${count === 1 ? "" : "s"} at line ${lineNumber}`);
    };
    let instruction;

    if (TWO_OPERAND.has(op)) {
      requireCount(2);
      const dst = parseRegister(operands[0], lineNumber);
      if (op === "ld" || op === "st") {
        instruction = { op, dst, src: parseRegister(operands[1], lineNumber) };
      } else if (operands[1].startsWith("#")) {
        instruction = { op, dst, immediate: parseImmediate(operands[1], lineNumber), isImmediate: true };
      } else {
        instruction = { op, dst, src: parseRegister(operands[1], lineNumber) };
      }
    } else if (JUMPS.has(op)) {
      requireCount(1);
      const target = labels.has(operands[0]) ? labels.get(operands[0]) : parseImmediate(operands[0], lineNumber);
      instruction = { op, target };
    } else if (op === "push") {
      requireCount(1);
      instruction = { op, immediate: parseImmediate(operands[0], lineNumber) };
    } else if (op === "pop" || op === "ret") {
      requireCount(0);
      instruction = { op };
    } else {
      throw new Error(`Invalid instruction '${op}' at line ${lineNumber}`);
    }
    instructions.push({ ...instruction, line: lineNumber });
  }
  return { instructions, labels };
}

class Cpu {
  constructor() {
    this.reset();
  }

  reset() {
    this.registers = new Int32Array(REGISTER_NAMES.length);
    this.registers[REGISTER_INDEX.get("SP")] = 0xffff;
    this.memory = new Uint8Array(0x10000);
    this.flags = { Z: false, N: false, C: false, V: false };
    this.halted = false;
  }

  setFlags(result, carry, overflow) {
    const value = result & 0xffff;
    this.flags = { Z: value === 0, N: (value & 0x8000) !== 0, C: carry, V: overflow };
    return value;
  }

  add(a, b) {
    a &= 0xffff;
    b &= 0xffff;
    const sum = a + b;
    const result = sum & 0xffff;
    return this.setFlags(result, (sum & 0x10000) !== 0, ((~(a ^ b) & (a ^ result) & 0x8000) !== 0));
  }

  subtract(a, b) {
    a &= 0xffff;
    b &= 0xffff;
    const result = (a - b) & 0xffff;
    return this.setFlags(result, a < b, (((a ^ b) & (a ^ result) & 0x8000) !== 0));
  }

  logic(op, a, b) {
    let result;
    if (op === "or") result = a | b;
    else if (op === "and") result = a & b;
    else result = a ^ b;
    return this.setFlags(result, false, false);
  }

  read(address) {
    if (address < 0 || address > 0xffff) throw new Error(`Memory address out of range: 0x${address.toString(16).toUpperCase()}`);
    return this.memory[address];
  }

  write(address, value) {
    if (address < 0 || address > 0xffff) throw new Error(`Memory address out of range: 0x${address.toString(16).toUpperCase()}`);
    this.memory[address] = value & 0xff;
    changedMemory.add(address);
  }

  push(value) {
    const currentSp = this.registers[REGISTER_INDEX.get("SP")];
    if (currentSp < 0xf002 || currentSp > 0xffff || (currentSp & 1) === 0) throw new Error("STACK OVERFLOW");
    const address = currentSp - 2;
    this.registers[REGISTER_INDEX.get("SP")] = address;
    this.write(address, value);
    this.write(address + 1, value >> 8);
  }

  pop() {
    const spIndex = REGISTER_INDEX.get("SP");
    const sp = this.registers[spIndex];
    if (sp < 0xf000 || sp > 0xfffd || (sp & 1) !== 1) throw new Error("STACK UNDERFLOW");
    const value = this.read(sp) | (this.read(sp + 1) << 8);
    this.registers[spIndex] = sp + 2;
    return value;
  }

  step(program) {
    const pcIndex = REGISTER_INDEX.get("PC");
    const pc = this.registers[pcIndex];
    if (pc === program.instructions.length) {
      this.halted = true;
      return null;
    }
    if (pc < 0 || pc >= program.instructions.length) throw new Error(`Program counter out of range: ${pc}`);
    const instruction = program.instructions[this.registers[pcIndex]++];
    const { op, dst, src, immediate, target } = instruction;
    const left = dst === undefined ? 0 : this.registers[dst];
    const right = src === undefined ? immediate : this.registers[src];

    switch (op) {
      case "mov": this.registers[dst] = instruction.isImmediate ? immediate : right; break;
      case "ld": this.registers[dst] = this.read(right) | (this.read(right + 1) << 8); break;
      case "st": this.write(left, right); this.write(left + 1, right >> 8); break;
      case "add": this.registers[dst] = this.add(left, right); break;
      case "sub": this.registers[dst] = this.subtract(left, right); break;
      case "or": case "and": case "xor": this.registers[dst] = this.logic(op, left, right); break;
      case "cmp": this.subtract(left, right); break;
      case "jmp": this.registers[pcIndex] = target; break;
      case "rjmp": this.registers[pcIndex] += target; break;
      case "breq": case "brne": case "brlo": case "brsh": case "brmi": case "brpl": case "brge": case "brlt": {
        const { Z, N, C, V } = this.flags;
        const take = op === "breq" ? Z : op === "brne" ? !Z : op === "brlo" ? C : op === "brsh" ? !C :
          op === "brmi" ? N : op === "brpl" ? !N : op === "brge" ? !(N ^ V) : Boolean(N ^ V);
        if (take) this.registers[pcIndex] = target;
        break;
      }
      case "push": this.push(immediate); break;
      case "pop": this.pop(); break;
      case "call": this.push(this.registers[pcIndex]); this.registers[pcIndex] = target; break;
      case "ret": this.registers[pcIndex] = this.pop(); break;
      default: throw new Error(`Unknown instruction '${op}'`);
    }
    return instruction;
  }
}

const cpu = new Cpu();
let program = null;
let executed = 0;
let isRunning = false;
let currentAddress = 0;

function hex(value, width = 4) {
  return (value >>> 0).toString(16).toUpperCase().padStart(width, "0");
}

function setBadge(state, label) {
  const badge = $("#state-badge");
  badge.className = `state-badge ${state}`;
  badge.lastChild.textContent = ` ${label}`;
}

function updateEditorInfo() {
  const count = sourceInput.value.split(/\r?\n/).length;
  $("#line-numbers").textContent = Array.from({ length: count }, (_, index) => index + 1).join("\n");
  $("#editor-info").textContent = program ? `${program.instructions.length} instructions assembled` : `${count} source lines`;
}

function updateRegisters() {
  const container = $("#registers");
  container.replaceChildren();
  REGISTER_NAMES.forEach((name, index) => {
    const cell = document.createElement("div");
    cell.className = `register-cell${changedRegisters.has(index) ? " changed" : ""}${name === "PC" || name === "SP" ? " special" : ""}`;
    const label = document.createElement("span");
    label.textContent = name;
    const value = document.createElement("strong");
    value.textContent = hex(cpu.registers[index]);
    cell.append(label, value);
    container.append(cell);
  });
  $("#pc-value").textContent = hex(cpu.registers[REGISTER_INDEX.get("PC")]);
  const flags = $("#flags");
  flags.replaceChildren();
  for (const name of ["Z", "N", "C", "V"]) {
    const flag = document.createElement("span");
    flag.className = `flag${cpu.flags[name] ? " active" : ""}`;
    flag.textContent = name;
    flags.append(flag);
  }
  $("#instruction-count").textContent = executed.toLocaleString();
}

function updateMemory() {
  const header = $("#memory-head");
  const body = $("#memory-body");
  header.replaceChildren();
  body.replaceChildren();
  const headRow = document.createElement("tr");
  ["ADDRESS", ...Array.from({ length: 8 }, (_, index) => `+${hex(index * 2, 2)}`)].forEach((label) => {
    const th = document.createElement("th");
    th.textContent = label;
    headRow.append(th);
  });
  header.append(headRow);
  for (let row = 0; row < 16; row++) {
    const base = (currentAddress + row * 16) & 0xffff;
    const tr = document.createElement("tr");
    const address = document.createElement("td");
    address.textContent = `0x${hex(base)}`;
    tr.append(address);
    for (let word = 0; word < 8; word++) {
      const cellAddress = base + word * 2;
      const cell = document.createElement("td");
      const value = cpu.read(cellAddress) | (cpu.read(cellAddress + 1) << 8);
      cell.textContent = hex(value);
      if (changedMemory.has(cellAddress) || changedMemory.has(cellAddress + 1)) cell.className = "changed";
      tr.append(cell);
    }
    body.append(tr);
  }
  $("#memory-range").textContent = `Showing 0x${hex(currentAddress)}–0x${hex((currentAddress + 0xff) & 0xffff)}`;
}

function showSummary(message, error = false) {
  const summary = $("#summary");
  summary.textContent = message;
  summary.classList.toggle("error-message", error);
}

function resetCpu() {
  stopExecution();
  cpu.reset();
  changedRegisters.clear();
  changedMemory.clear();
  executed = 0;
  setBadge("ready", "READY");
  showSummary("CPU reset. Registers and memory cleared; SP initialized to 0xFFFF.");
  updateRegisters();
  updateMemory();
}

function compileSource() {
  program = assemble(sourceInput.value);
  resetCpu();
  updateEditorInfo();
  return program;
}

function recordStep(instruction) {
  executed++;
  if (instruction) {
    if (instruction.dst !== undefined) changedRegisters.add(instruction.dst);
    changedRegisters.add(REGISTER_INDEX.get("PC"));
    if (instruction.op === "push" || instruction.op === "pop" || instruction.op === "call" || instruction.op === "ret") {
      changedRegisters.add(REGISTER_INDEX.get("SP"));
    }
  }
}

function finishExecution(message, state = "complete", label = "COMPLETE") {
  isRunning = false;
  sourceInput.disabled = false;
  $("#sample-select").disabled = false;
  $("#run-button").disabled = false;
  $("#step-button").disabled = false;
  $("#stop-button").disabled = true;
  setBadge(state, label);
  showSummary(message, state === "error");
  updateRegisters();
  updateMemory();
}

function executeOne() {
  if (!program) compileSource();
  const pc = cpu.registers[REGISTER_INDEX.get("PC")];
  if (pc < 0 || pc >= program.instructions.length) {
    cpu.halted = true;
    finishExecution(`Execution complete. No instruction at PC ${pc}. ${changedMemory.size} memory byte(s) written.`);
    return false;
  }
  const instruction = program.instructions[pc];
  const breakpoint = Number.parseInt($("#breakpoint").value, 10) || 0;
  if (isRunning && breakpoint > 0 && instruction.line === breakpoint) {
    finishExecution(`Paused at breakpoint on source line ${breakpoint}.`, "ready", "PAUSED");
    return false;
  }
  const limit = Number.parseInt($("#max-steps").value, 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000000) {
    throw new Error("Max steps must be a whole number from 1 to 1,000,000.");
  }
  if (executed >= limit) {
    finishExecution(`Stopped after reaching the ${limit.toLocaleString()}-step limit.`, "ready", "LIMIT");
    return false;
  }
  const completedInstruction = cpu.step(program);
  recordStep(completedInstruction);
  return true;
}

function runChunk() {
  if (!isRunning) return;
  try {
    for (let count = 0; count < 300 && isRunning; count++) {
      if (!executeOne()) return;
    }
    updateRegisters();
    updateMemory();
    if (isRunning) window.setTimeout(runChunk, 0);
  } catch (error) {
    finishExecution(error.message, "error", "ERROR");
  }
}

function startExecution() {
  try {
    if (!program) compileSource();
    isRunning = true;
    sourceInput.disabled = true;
    $("#sample-select").disabled = true;
    $("#run-button").disabled = true;
    $("#step-button").disabled = true;
    $("#stop-button").disabled = false;
    setBadge("running", "RUNNING");
    showSummary("Executing program…");
    window.setTimeout(runChunk, 0);
  } catch (error) {
    finishExecution(error.message, "error", "ERROR");
  }
}

function stopExecution() {
  isRunning = false;
  $("#run-button").disabled = false;
  $("#step-button").disabled = false;
  $("#stop-button").disabled = true;
}

function stepExecution() {
  try {
    if (!program) compileSource();
    const pc = cpu.registers[REGISTER_INDEX.get("PC")];
    const didStep = executeOne();
    if (didStep) {
      const next = cpu.registers[REGISTER_INDEX.get("PC")];
      showSummary(`Stepped ${program.instructions[pc].op.toUpperCase()} from source line ${program.instructions[pc].line} · next PC ${hex(next)}.`);
      setBadge("ready", "STEPPED");
      updateRegisters();
      updateMemory();
    }
  } catch (error) {
    finishExecution(error.message, "error", "ERROR");
  }
}

function downloadSource() {
  const blob = new Blob([sourceInput.value], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "program.asm";
  link.click();
  URL.revokeObjectURL(url);
}

function updateMemoryAddress() {
  const raw = $("#memory-address").value.trim().replace(/^0x/i, "");
  if (!/^[\da-f]{1,4}$/i.test(raw)) {
    showSummary("Enter a hexadecimal memory address from 0000 to FFFF.", true);
    $("#memory-address").value = hex(currentAddress);
    return;
  }
  currentAddress = Number.parseInt(raw, 16) & 0xfff0;
  $("#memory-address").value = hex(currentAddress);
  updateMemory();
}

sourceInput.value = SAMPLES.fibonacci;
updateEditorInfo();
updateRegisters();
updateMemory();

sourceInput.addEventListener("input", () => {
  program = null;
  updateEditorInfo();
});
sourceInput.addEventListener("scroll", () => { $("#line-numbers").scrollTop = sourceInput.scrollTop; });
$("#sample-select").addEventListener("change", (event) => {
  const name = event.target.value;
  if (!name) return;
  sourceInput.value = SAMPLES[name];
  program = null;
  resetCpu();
  updateEditorInfo();
  event.target.value = "";
});
$("#run-button").addEventListener("click", startExecution);
$("#step-button").addEventListener("click", stepExecution);
$("#stop-button").addEventListener("click", () => finishExecution("Execution stopped by user.", "ready", "STOPPED"));
$("#reset-button").addEventListener("click", () => {
  try {
    if (!program) program = assemble(sourceInput.value);
    resetCpu();
    updateEditorInfo();
  } catch (error) {
    finishExecution(error.message, "error", "ERROR");
  }
});
$("#save-button").addEventListener("click", downloadSource);
$("#file-input").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    sourceInput.value = await file.text();
    program = null;
    resetCpu();
    updateEditorInfo();
  } catch (error) {
    finishExecution(`Could not read file: ${error.message}`, "error", "ERROR");
  }
  event.target.value = "";
});
$("#memory-go").addEventListener("click", updateMemoryAddress);
$("#memory-address").addEventListener("keydown", (event) => {
  if (event.key === "Enter") updateMemoryAddress();
});
