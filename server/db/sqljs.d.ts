declare module 'sql.js/dist/sql-wasm-inline.js' {
  const initSqlJs: (config?: Record<string, unknown>) => Promise<{
    Database: new (data?: ArrayLike<number>) => {
      exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>;
      prepare(sql: string): {
        bind(values?: unknown[]): boolean;
        step(): boolean;
        getAsObject(): Record<string, unknown>;
        free(): void;
      };
      export(): Uint8Array;
      getRowsModified(): number;
    };
  }>;
  export default initSqlJs;
}
