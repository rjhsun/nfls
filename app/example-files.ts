/** The files of the example circuits. They are only loaded when someone opens an example. */
export default import.meta.glob("../library/example_circuits/*.json", { import: "default", eager: true });
