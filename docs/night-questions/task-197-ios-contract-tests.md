# Task 197 — iOS route contracts

- **Should a new enum value (e.g. a sixth feed item `type`) count as breaking?** Default shipped: yes — Swift `Codable` string enums throw on an unknown value, so `iosRouteContracts` fails until the baseline is re-accepted (`cp docs/contracts/ios-routes.json docs/contracts/ios-routes.baseline.json`). If the native app decodes enums leniently (`unknown` fallback case), say so and the rule can drop to a warning.
