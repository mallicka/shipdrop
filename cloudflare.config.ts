import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "shipdrop",
		compatibilityDate: "2026-01-01",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "src/worker.ts",
		env: {
			SHIPDROP_REQUIRE_AUTH: bindings.text("false"),
			RESEND_FROM_EMAIL: bindings.text("ShipDrop <shipdrop@cliniqx.ai>"),
		},
	},
});
