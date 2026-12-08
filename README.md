# ontwatch

[![CI](https://github.com/usangg/ontwatch/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/usangg/ontwatch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-5eead4.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/node-20%2B-7c9cff.svg)](package.json)

Инвентарь ONT и здоровье оптики PON/EPON в одном экране: уровни Rx/Tx, расчёт
оптического бюджета, деградация и диагностика **до звонка абонента**. Показывает
не только «кто упал», но и почему: питание, LOS, авторизация или медленное
ухудшение линии.

![Дашборд ontwatch](docs/screenshot.png)

> Демо-режим не требует OLT и SNMP: три синтетические OLT, восемь PON-портов и
> 48 ONT с детерминированными сценариями. Скриншот выше снят именно с демо.

## Зачем

Zabbix и SNMP-мониторинг хорошо отвечают на вопрос «жив ли порт». Но абонент
звонит не когда порт down, а когда «интернет тупит»: Rx уже −26 dBm, коннектор
загрязнился, сплиттер перегружен. `ontwatch` держит в фокусе именно оптику:

- **Rx/Tx по каждому ONT** с порогами GPON, EPON и XGS-PON.
- **Оптический бюджет** — расчёт ожидаемого Rx по сплиттеру, волокну, сваркам и
  коннекторам; сравнение с измерением и запас до чувствительности приёмника.
- **Диагностика причины**: dying gasp, LOS, auth fail, admin down, низкий Rx,
  высокий Tx, дрейф затухания, исчерпанный бюджет.
- **История уровня Rx** и события по ONT — видно, когда линия начала деградировать.
- **Калькулятор «что если»** — прикинуть бюджет до выезда на объект.
- **Read-only**: приложение не пишет в OLT, только читает SNMP.

## Быстрый старт

Нужен Node.js 20+ (проверено на 24).

```bash
git clone https://github.com/usangg/ontwatch.git
cd ontwatch
npm install
npm run demo
# http://localhost:8080
```

Демо также можно запустить без `cross-env`:

```bash
# Linux / macOS
DEMO=1 npm start

# PowerShell
$env:DEMO='1'; npm start
```

## Подключение реальной OLT

```bash
cp .env.example .env
# отредактируй .env: PORT, INVENTORY_FILE, ONTWATCH_PASSWORD
npm start
```

Открой `http://localhost:8080` и нажми **+ OLT**. Понадобится read-only
SNMP-доступ:

| Поле | Пример | Комментарий |
| --- | --- | --- |
| IP / host | `10.10.0.11` | IP или DNS-имя OLT |
| SNMP community | `public` | только read-only |
| Порт | `161` | обычно 161 |
| Версия | `2c` | v1 тоже поддерживается |
| Интервал | `60` | от 15 до 3600 секунд |
| Вендор | `Huawei` | профиль оптики зависит от вендора |

Настройки OLT сохраняются в `INVENTORY_FILE` (по умолчанию
`./data/inventory.json`, права `0600`). Состояние ONT и история оптики живут в
памяти процесса.

### SNMP-профили

| Вендор | Оптика из коробки | Как включить |
| --- | --- | --- |
| Huawei | да, DDM-таблица MA5800 | выбрать `Huawei` |
| ZTE, BDCOM, Eltex, другой | нет | задать `ONT_RX_OID` / `ONT_TX_OID` |

Для незнакомого вендора укажи OID таблиц Rx/Tx и масштаб значения:

```bash
ONT_RX_OID=1.3.6.1.4.1.2011.6.128.1.1.2.51.1.4
ONT_TX_OID=1.3.6.1.4.1.2011.6.128.1.1.2.51.1.3
ONT_OPTIC_SCALE=0.01   # сырое значение * scale = dBm
```

`ONT_OPTIC_SCALE` по умолчанию `0.01` (сотые доли dBm). OID должны быть
табличными: приложение делает `subtree` и сопоставляет Rx/Tx по одинаковому
индексу.

### Ограничения live-режима

- Из SNMP не приходит топология сплиттеров и длина волокна. Поэтому в live-режиме
  `topologyKnown: false`: ожидаемый Rx и запас не выдумываются, а диагностика
  опирается на измеренные уровни и пороги. Калькулятор бюджета работает отдельно.
- Для Huawei используется встроенный профиль DDM. На разных версиях прошивок OID
  могут отличаться — при необходимости переопредели их через env.
- История и события хранятся в памяти и очищаются при перезапуске. Это осознанно:
  проект про оперативный обзор, а не про замену TSDB.
- Приложение ничего не меняет на OLT: нет set-запросов, нет reboot, нет
  переавторизации ONT.

## Конфигурация

Переменные окружения (или `.env`):

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `PORT` | `8080` | HTTP-порт |
| `HOST` | `0.0.0.0` | адрес прослушивания |
| `DEMO` | `0` | `1` — синтетическая сеть без SNMP |
| `INVENTORY_FILE` | `./data/inventory.json` | файл с настройками OLT |
| `HISTORY_POINTS` | `72` | точек истории Rx на ONT (12–600) |
| `POLL_INTERVAL_MS` | `5000` | зарезервировано для адаптера |
| `SNMP_TIMEOUT_MS` | `2500` | таймаут SNMP-запроса |
| `ONT_RX_OID` | — | OID таблицы Rx |
| `ONT_TX_OID` | — | OID таблицы Tx |
| `ONT_OPTIC_SCALE` | `0.01` | масштаб сырого значения |
| `ONTWATCH_USER` | `admin` | логин Basic auth |
| `ONTWATCH_PASSWORD` | — | если задан, UI и API закрыты Basic auth |

## API

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/healthz` | статус, режим, число OLT |
| `GET` | `/api/state` | полный снимок: OLT, ONT, сводка |
| `GET` | `/api/events` | SSE-поток снимков |
| `GET` | `/api/onts/:id` | карточка ONT: история, события, проблемы |
| `POST` | `/api/diagnostics` | расчёт бюджета и диагностика по параметрам |
| `POST` | `/api/probe` | проверить SNMP-доступ к OLT |
| `POST` | `/api/olts` | добавить OLT |
| `PATCH` | `/api/olts/:id` | изменить имя, интервал, локацию |
| `DELETE` | `/api/olts/:id` | удалить OLT |
| `POST` | `/api/olts/:id/poll` | опросить OLT вне расписания |

Пример диагностики:

```bash
curl -s http://localhost:8080/api/diagnostics \
  -H 'content-type: application/json' \
  -d '{"technology":"GPON","splitterRatio":16,"fiberKm":3.2,"splices":2,"connectors":2,"oltTxDbm":3.5,"rxDbm":-18.5}'
```

Ответ содержит `budget` (ожидаемый Rx, запас, дельта, вердикт), `status` и
список `issues` с кодами `rx-low`, `budget-drift`, `tx-high` и т.д.

## Как это устроено

```
src/optics.js   чистая математика бюджета, статусы, диагностика
src/store.js    валидация и JSON-хранилище настроек OLT
src/poller.js   опрос, история, снимки, events
src/snmp.js     read-only SNMP-адаптер и профили вендоров
src/demo.js     детерминированная демо-сеть
src/app.js      REST, SSE, Basic auth, статика, CSP
src/server.js   сборка приложения и graceful shutdown
public/         дашборд без сборки и внешних запросов
```

`src/optics.js` не знает про сеть и время — поэтому бюджет и диагностику легко
тестировать. Демо-адаптер и SNMP-адаптер отдают один и тот же формат ONT.

## Тесты и CI

```bash
npm test
```

29 тестов на `node:test`: математика бюджета и порогов, диагностика, демо-сеть,
хранилище, poller, REST/SSE. CI гоняет тесты на Node 20, 22 и 24, поднимает
демо-сервер и проверяет API, а также собирает Docker-образ.

## Docker

```bash
docker compose up --build
# http://localhost:8080 — демо
```

Или вручную:

```bash
docker build -t ontwatch .
docker run --rm -p 8080:8080 -e DEMO=1 ontwatch
```

Для live-режима смонтируй каталог с `inventory.json` и передай `ONT_RX_OID` /
`ONT_TX_OID`, если вендор не Huawei.

## Скриншоты

- `docs/screenshot.png` — полный дашборд демо-сети.
- Для стабильных снимков дашборд поддерживает `?static=1`: отключает SSE и
  анимации.

## Лицензия

MIT. См. [LICENSE](LICENSE).

---

Сделано [usangg](https://github.com/usangg) · [данила](https://danila.bibibubuaboba.fun/)
