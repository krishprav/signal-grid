export const SIZE = 4;

const designs = [
  ["0110", "1111", "0110", "0010"],
  ["1001", "1111", "0110", "0110"],
  ["1110", "1010", "1110", "0011"],
];

export function runs(values) {
  const lengths = [];
  let current = 0;
  for (const value of values) {
    if (value) {
      current += 1;
    } else if (current) {
      lengths.push(current);
      current = 0;
    }
  }
  if (current) lengths.push(current);
  return lengths;
}

export const puzzles = designs.map((design) => {
  const board = design.map((row) => [...row].map(Number));
  return {
    solution: board.flat(),
    rows: board.map(runs),
    columns: board[0].map((_, column) => runs(board.map((row) => row[column]))),
  };
});
