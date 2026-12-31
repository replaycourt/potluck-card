declare module '*.css';
declare module '*.svg' { const address: string; export default address; }
interface ImportMeta { glob(pattern: string, options: { eager: true; query: '?url'; import: 'default' }): Record<string, string> }
