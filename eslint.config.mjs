import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

// 保持与 Next.js 15 核心规则一致，统一禁止隐式 any 与未使用变量。
const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      ".next-*/**",
      "out/**",
      "next-env.d.ts",
      "Up/**",
      ".localdb/**",
      ".superpowers/**",
      "src/lib/meihua/_build/**",
      // Python 虚拟环境（由 /init 向导第 2 步或 npm run setup 在应用根创建）：
      // 里面是第三方包的 JS，扫进来会让 lint 门禁报上千条无关错误。
      ".venv/**",
      "venv/**",
      "**/site-packages/**",
    ],
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
];

export default eslintConfig;
