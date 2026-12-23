import typescript from "@typescript-eslint/eslint-plugin";
import js from "@eslint/js";
import parser from "@typescript-eslint/parser";

export default [
  js.configs.recommended,
  {
    files: ["src/**/*.ts", "test/**/*.mjs"],
    plugins: { "@typescript-eslint": typescript },
    rules: {
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": "error",
    },
    languageOptions: {
      parser,
      globals: { process: "readonly", console: "readonly", URL: "readonly" },
    },
  },
];
