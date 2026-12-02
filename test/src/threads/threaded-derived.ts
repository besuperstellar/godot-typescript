import ThreadedData from './threaded-data.ts';

// A script whose class extends another script's: its declarations entry lists threaded-data.ts among its sources, which
// an export ships stripped, so in the threads probe's exported case (run by test/export/check.py) only the pack's
// stripped_at_export mark lets the entry answer.
export default class ThreadedDerived extends ThreadedData {}
