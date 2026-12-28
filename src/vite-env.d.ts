/// <reference types="vite/client" />

declare module "*.rattle?raw" {
  const content: string;
  export default content;
}
