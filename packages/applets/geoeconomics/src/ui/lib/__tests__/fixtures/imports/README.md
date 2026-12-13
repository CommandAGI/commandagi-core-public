# Import fixtures

Slices copied from the real upstreams on 2026-11-06. Rows are unchanged; only the countries and units below were kept.

| file | upstream | request |
|---|---|---|
| `worldbank-gdp.json` | World Bank Open Data, NY.GDP.MKTP.CD | `api.worldbank.org/v2/country/US;CN;DE;JP;KR;IN;SA;RU;BR;FR/indicator/NY.GDP.MKTP.CD?date=2022:2023` |
| `worldbank-industry.json` | World Bank Open Data, NV.IND.TOTL.CD (United States has no value) | the same countries |
| `eia-petroleum-production-2022.json` | U.S. EIA International, product 53, activity 1, TBPD, 2022 | `api.eia.gov/v2/international/data` with 12 countries |
| `eia-primary-energy-production-2022.json` | U.S. EIA International, product 44, activity 1, MTOE only, 2022 | 8 countries |
| `eia-primary-energy-consumption-2022.json` | U.S. EIA International, product 44, activity 2, MTOE only, 2022 | 8 countries |
| `comtrade-merchandise-exports-2022.json` | UN Comtrade public preview, total exports to World, 2022 | `comtradeapi.un.org/public/v1/preview/C/A/HS`, 7 reporters (Russia returned none) |
| `usgs-mcs2025-rare-earths.csv` | USGS Mineral Commodity Summaries 2025, rare earths rows | the ScienceBase file in `USGS_MCS_CSV_URL` |
