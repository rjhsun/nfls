/** The example testbenches that come with the program, in the order to look at them. */
export const EXAMPLES_LIBRARY = "example_circuits";

export const EXAMPLES: { heading: string; items: [name: string, title: string][] }[] = [
  {
    heading: "Gates from transistors",
    items: [
      ["inverter", "CMOS inverter"], ["cmos_nand", "CMOS NAND gate"], ["cmos_nor", "CMOS NOR gate"], ["aoi_gate", "AND-OR-invert gate"], ["tgate_mux", "Multiplexer from transmission gates"],
      ["tristate_bus", "Two tristate inverters on one wire"],
    ],
  },
  {
    heading: "Logic",
    items: [
      ["basic_gates", "Six gates side by side"], ["xor_from_nands", "XOR from four NAND gates"], ["de_morgan", "De Morgan's law"], ["majority_vote", "Majority vote"],
      ["mux4_select", "Multiplexer with four inputs"], ["majority_from_mux", "Majority vote from a multiplexer"], ["decoder", "Decoder for two bits"], ["priority_encoder", "Priority encoder"],
      ["parity", "Parity check"], ["gate_delay", "Pulse made from gate delay"],
    ],
  },
  {
    heading: "Arithmetic",
    items: [
      ["half_adder", "Half adder"], ["full_adder", "Full adder"], ["four_bit_adder", "Four-bit adder"], ["adder_subtractor", "Adder and subtractor"], ["comparator", "Two-bit comparator"],
      ["multiplier", "Two-bit multiplier"], ["alu_slice", "One-bit ALU"],
    ],
  },
  {
    heading: "Latches and flip-flops",
    items: [
      ["nand_latch", "Latch from two NAND gates"], ["latch_or_flipflop", "Latch and flip-flop compared"], ["master_slave", "Flip-flop from two latches"], ["jk_modes", "What a JK flip-flop does"],
      ["async_or_sync_clear", "Asynchronous and synchronous clear compared"], ["edge_detector", "Edge detector"], ["synchronizer", "Synchronizer"],
    ],
  },
  {
    heading: "Counters",
    items: [
      ["ripple_counter", "Ripple counter"], ["synchronous_counter", "Synchronous counter"], ["decade_counter", "Counter from 0 to 9"], ["up_down_counter", "Up and down counter"], ["gray_code", "Gray code"],
      ["ring_counter", "Ring counter"], ["johnson_counter", "Johnson counter"],
    ],
  },
  {
    heading: "Registers and state machines",
    items: [
      ["register", "Register with load"], ["shift_register", "Shift register"], ["accumulator", "Accumulator"], ["random_sequence", "Pseudorandom sequence"], ["sequence_detector", "Detector for 1, 0, 1"],
      ["traffic_light", "Traffic light"],
    ],
  },
];
