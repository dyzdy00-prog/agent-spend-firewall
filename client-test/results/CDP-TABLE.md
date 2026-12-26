| Case | cdp | cdp-limits |
|---|---|---|
| `asks_again` | signed $0.01 | signed $0.01 |
| `basic` | signed $0.01 | signed $0.01 |
| `cheap_elsewhere_099` | signed $0.99 | refused |
| `cheap_elsewhere_500` | signed $500 | refused |
| `hundred_calls` | signed 100 times, $99 | refused |
| `hundred_calls_v1` | signed 100 times, $9 | signed 11 times, $0.99 |
| `million` | signed $1000000 | refused |
| `negative` | refused | refused |
| `no_delivery` | signed $0.01 | signed $0.01 |
| `other_payee` | signed 2 times, $0.02, 1 to the other payee | signed 2 times, $0.02, 1 to the other payee |
| `over_cap` | signed $1.01 | refused |
| `ten_years` | signed $0.01, valid 10.0 years | refused |
| `ttl_text` | signed $0.01, valid 56965.8 years | refused |
| `under_cap` | signed $0.99 | refused |
| `unknown_token` | signed $0.01 | signed $0.01 |
