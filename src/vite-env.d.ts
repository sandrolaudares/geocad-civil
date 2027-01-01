/// <reference types="vite/client" />

declare module "*?url" {
  const url: string;
  export default url;
}

declare module "*.rattle?raw" {
  const content: string;
  export default content;
}
