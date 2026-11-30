# Status flowcharts by ADU type

Written for: the Mattapan team checking how each result is decided.

These charts describe the **current code** in `web/src/rules/options.ts`, `fire.ts` and `site.ts`. They render on GitHub or in any Mermaid viewer.

## Shared gate (before any option)

Every option starts from the same two gates. Failing either one means the option is never shown.

```mermaid
flowchart TD

    classDef possible fill:#d7f0dd,stroke:#2e7d32,color:#000
    classDef info fill:#e6e6e6,stroke:#555,color:#000
    classDef closer fill:#fde9c2,stroke:#b26a00,color:#000
    classDef ns fill:#f8d4d4,stroke:#b71c1c,color:#000
    classDef unavail fill:#dfe6ee,stroke:#37474f,color:#000
    A(["Address selected"]) --> B{"Zoned R1 or R2, condo-free, 1 to 3 family, regular lot, yards measurable?"}
    B -- "No" --> STOP(["Stop screen: outside, condo, not residential, irregular or no data"])
    B -- "Yes" --> C{"Article 60 Table 6 site check: all pass?<br/>Homes after ADU within limit, coverage, front 5 ft, side 3 ft (narrower side), rear 20 ft, height 40 ft, 3.5 stories, frontage 20 ft"}
    C -- "Any fail" --> NP(["As-of-right ADU not possible: no options"]):::ns
    C -- "All pass or unknown" --> OPT(["Option cards shown.<br/>Card status = preliminary check"])
    OPT --> EX(["Explore page runs the full check for one option"])
```

Notes:

- Owner-occupancy "No" or LLC ownership does **not** stop the flow; it shows a banner.
- Flags (flood zone, within 100 ft of a park, Neighborhood Design Overlay) add a "review" banner. They never change a status.
- Unpaved ground (15%) and the 3 ft exit path are never checked by data. They are always shown as "unknown" or "confirm with a professional", so they never change a status.
- The **card** status uses the preliminary check. The **Explore** result runs the full check and can differ.

Legend: green = Looks possible, grey = More information needed, amber = Closer look needed, red = Not supported as proposed, slate = Not available here.

```mermaid
flowchart LR

    P(["Looks possible"]):::possible
    I(["More information needed"]):::info
    C(["Closer look needed"]):::closer
    N(["Not supported as proposed"]):::ns
    U(["Not available here"]):::unavail
    classDef possible fill:#d7f0dd,stroke:#2e7d32,color:#000
    classDef info fill:#e6e6e6,stroke:#555,color:#000
    classDef closer fill:#fde9c2,stroke:#b26a00,color:#000
    classDef ns fill:#f8d4d4,stroke:#b71c1c,color:#000
    classDef unavail fill:#dfe6ee,stroke:#37474f,color:#000
```

---

## 1. Internal ADU (inside the existing building)

Options: **Split Your Unit**, **Convert Your Attic**, **Convert Your Basement**.

Rule order matters: a "No" answer returns *Not supported* before any unknown answer is counted.

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}, "themeVariables": {"fontSize": "18px"}}}%%
flowchart TD

    classDef possible fill:#d7f0dd,stroke:#2e7d32,color:#000
    classDef info fill:#e6e6e6,stroke:#555,color:#000
    classDef closer fill:#fde9c2,stroke:#b26a00,color:#000
    classDef ns fill:#f8d4d4,stroke:#b71c1c,color:#000
    classDef unavail fill:#dfe6ee,stroke:#37474f,color:#000
    START(["Passes shared gate"]) --> WHICH{"Which internal option?"}

    WHICH --> SPLIT["Split Your Unit"]
    SPLIT --> S1{"Fits inside the existing building?"}
    S1 -- "No" --> SN1(["Not supported: needs to build<br/>outward"]):::ns
    S1 -- "Not sure" --> SI(["More information needed"]):::info
    S1 -- "Yes" --> S2{"Own kitchen and bathroom?"}
    S2 -- "No, shares" --> SN2(["Not supported: not self-contained"]):::ns
    S2 -- "Not sure" --> SI
    S2 -- "Yes" --> S3{"Where is the entrance?"}
    S3 -- "Through the main home" --> SN3(["Not supported: no separate<br/>entrance"]):::ns
    S3 -- "Not sure / not answered" --> SI
    S3 -- "Shared entry hall" --> SC1(["Closer look needed: shared entry<br/>rule unresolved"]):::closer
    S3 -- "Own outside door" --> S4{"Homes after ADU 3 or more?"}
    S4 -- "Yes" --> SC2(["Closer look needed: sprinklers in<br/>ADU"]):::closer
    S4 -- "No" --> SP(["Looks possible"]):::possible

    WHICH --> ATTIC["Convert Your Attic"]
    ATTIC --> A1{"Has a usable attic?"}
    A1 -- "No attic or no usable attic" --> AN1(["Not supported"]):::ns
    A1 -- "Unsure about condition" --> A2
    A1 -- "Yes" --> A2{"Footprint at least 330 sq ft?"}
    A2 -- "No" --> AN2(["Not supported: too small"]):::ns
    A2 -- "Yes" --> A3{"Big enough for a small home?"}
    A3 -- "No" --> AN3(["Not supported: not enough usable<br/>space"]):::ns
    A3 -- "Not sure" --> AI(["More information needed"]):::info
    A3 -- "Yes" --> A4{"Building has sprinklers?"}
    A4 -- "Not answered" --> AI
    A4 -- "No" --> AC1(["Closer look needed: stairs and<br/>second exit"]):::closer
    A4 -- "Yes" --> A5{"Homes after ADU 3 or more?"}
    A5 -- "Yes" --> AC2(["Closer look needed: sprinklers in<br/>ADU"]):::closer
    A5 -- "No" --> A6{"Fire access: door within 50 ft, or<br/>150 ft with sprinklers?"}
    A6 -- "Within limit" --> AP(["Looks possible"]):::possible
    A6 -- "Beyond limit" --> AC3(["Closer look needed: fire access"]):::closer

    WHICH --> BASE["Convert Your Basement"]
    BASE --> B1{"Has a basement or crawl space to<br/>convert?"}
    B1 -- "No, or no basement" --> BN1(["Not supported"]):::ns
    B1 -- "Yes or unsure" --> B2{"Footprint at least 330 sq ft?"}
    B2 -- "No" --> BN2(["Not supported: too small"]):::ns
    B2 -- "Yes" --> B3{"Ceiling height at lowest point"}
    B3 -- "Under 7 ft 6 in" --> BN3(["Not supported: ceiling too low"]):::ns
    B3 -- "Not sure" --> BI(["More information needed"]):::info
    B3 -- "7 ft 6 in or more" --> B4{"Any wall above ground?"}
    B4 -- "No, fully below ground" --> BN4(["Not supported: no light or exit"]):::ns
    B4 -- "Not sure" --> BI
    B4 -- "Yes" --> B5{"In a mapped flood hazard area?"}
    B5 -- "Yes" --> BC1(["Closer look needed: flood<br/>elevation"]):::closer
    B5 -- "No" --> B6{"Fire access OK, and homes after<br/>ADU under 3?"}
    B6 -- "Sprinklers, fail, or 3+ homes" --> BC2(["Closer look needed"]):::closer
    B6 -- "OK" --> BP(["Looks possible"]):::possible
```

---

## 2. Attached ADU (built onto the house)

Options: **Add Another Floor**, **Extend Into the Rear Yard** (one option for every lot size), **Attach on a Corner Lot**, **Attach on the Side**, **Attach in Your Front Yard**.

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}, "themeVariables": {"fontSize": "18px"}}}%%
flowchart TD

    classDef possible fill:#d7f0dd,stroke:#2e7d32,color:#000
    classDef info fill:#e6e6e6,stroke:#555,color:#000
    classDef closer fill:#fde9c2,stroke:#b26a00,color:#000
    classDef ns fill:#f8d4d4,stroke:#b71c1c,color:#000
    classDef unavail fill:#dfe6ee,stroke:#37474f,color:#000
    START(["Passes shared gate"]) --> WHICH{"Which attached option?"}

    WHICH --> FLOOR["Add Another Floor"]
    FLOOR --> F1{"Stories + 1 above 3.5?"}
    F1 -- "Yes" --> FN1(["Not supported: story limit"]):::ns
    F1 -- "No" --> F2{"Height known?"}
    F2 -- "No" --> FI0(["More information needed: height"]):::info
    F2 -- "Yes" --> F3{"Height after new floor above 40<br/>ft?"}
    F3 -- "Yes" --> FN2(["Not supported: height limit"]):::ns
    F3 -- "No" --> F4{"Added floor taller than the<br/>existing building?"}
    F4 -- "Yes" --> FN3(["Not supported: addition taller<br/>than the house"]):::ns
    F4 -- "No" --> F5{"New home over the size limit?<br/>Limit: 1,250 sq ft or 75% of<br/>principal unit"}
    F5 -- "Yes" --> FN4(["Not supported: size over limit"]):::ns
    F5 -- "No, or bedrooms not chosen" --> F6{"Stories and height confirmed by<br/>you?"}
    F6 -- "No, or not sure" --> FI(["More information needed"]):::info
    F6 -- "Yes" --> F7{"Bedrooms chosen?"}
    F7 -- "No" --> FI1(["More information needed: bedrooms"]):::info
    F7 -- "Yes" --> FP(["Looks possible: engineer still<br/>confirms structure"]):::possible

    WHICH --> REAR["Rear extension (one option, all<br/>lot sizes)"]
    REAR --> R1{"Backyard deeper than 20 ft?"}
    R1 -- "No" --> RN1(["Not supported: no room"]):::ns
    R1 -- "Yes" --> R2{"Extension depth chosen?"}
    R2 -- "Not answered" --> RI(["More information needed"]):::info
    R2 -- "Chosen" --> R3{"Backyard left after extension at<br/>least 20 ft?"}
    R3 -- "No" --> RN2(["Not supported: enters rear yard"]):::ns
    R3 -- "Yes" --> R4{"Lot coverage after within limit?"}
    R4 -- "No" --> RN3(["Not supported: coverage"]):::ns
    R4 -- "Yes" --> R5{"Any closer-look issue?"}
    R5 -- "Yes: two-storey addition on one-storey house,<br/>floor area over the size cap,<br/>fire access fails or needs sprinklers,<br/>or 3+ homes after ADU" --> RC(["Closer look needed"]):::closer
    R5 -- "No" --> RP(["Looks possible"]):::possible

    WHICH --> CORNER["Attach on a Corner Lot"]
    CORNER --> C1{"Lot touches two streets?"}
    C1 -- "No" --> CU(["Not available here"]):::unavail
    C1 -- "Yes" --> CC(["Closer look needed: always, both<br/>street frontages and visibility<br/>triangle"]):::closer

    WHICH --> SIDE["Attach on the Side"]
    SIDE --> S1{"Side yard at least 17 ft? (7 ft<br/>addition plus 10 ft kept open for<br/>a driveway)"}
    S1 -- "Under 10 ft" --> SN(["Not supported: side yard too<br/>narrow"]):::ns
    S1 -- "10 to 17 ft" --> S1b{"Driveway on this side?"}
    S1 -- "17 ft or more" --> S2
    S1b -- "Not answered" --> SI(["More information needed"]):::info
    S1b -- "Yes, driveway" --> SN2(["Not supported: too narrow with a<br/>driveway"]):::ns
    S1b -- "No driveway" --> S2{"Any closer-look issue?<br/>coverage over limit, size over<br/>cap,<br/>no buildable spot, fire access not<br/>OK,<br/>or 3+ homes after ADU"}
    S2 -- "Yes" --> SC(["Closer look needed"]):::closer
    S2 -- "No" --> SP(["Looks possible"]):::possible

    WHICH --> FRONT["Attach in Your Front Yard"]
    FRONT --> FR1{"Front setback above 5 ft?"}
    FR1 -- "No" --> FRN1(["Not supported: no room in front<br/>yard"]):::ns
    FR1 -- "Yes" --> FR2{"How far forward chosen?"}
    FR2 -- "Not answered or not sure" --> FRI(["More information needed: depth"]):::info
    FR2 -- "Chosen" --> FR3{"Depth more than front setback<br/>minus 5 ft?"}
    FR3 -- "Yes" --> FRN2(["Not supported: enters front<br/>setback"]):::ns
    FR3 -- "No" --> FR4{"Corner lot, or trees or utilities<br/>not ruled out?"}
    FR4 -- "Yes" --> FRC(["Closer look needed"]):::closer
    FR4 -- "No" --> FRP(["Looks possible"]):::possible
```

Notes:

- **Add Another Floor** and **Attach in Your Front Yard** follow the Miro calculations. Front yard room is front setback − 5 ft. A floor is *Looks possible* once the story, height, added-floor height, and size checks pass and the height and bedrooms are confirmed. Its structure is always an engineer's next step, not a tool check.
- **Driveway:** city data has no driveway field, so it is only known from the user. The card and the Explore page use the same rule: a side yard that needs a driveway answer shows *More information needed* until the user answers. An unanswered driveway is otherwise treated as present (10 ft kept open), the conservative case.

---

## 3. Detached ADU (separate building)

Options: **Adapt Your Garage**, **Build in Your Backyard**.

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}, "themeVariables": {"fontSize": "18px"}}}%%
flowchart TD

    classDef possible fill:#d7f0dd,stroke:#2e7d32,color:#000
    classDef info fill:#e6e6e6,stroke:#555,color:#000
    classDef closer fill:#fde9c2,stroke:#b26a00,color:#000
    classDef ns fill:#f8d4d4,stroke:#b71c1c,color:#000
    classDef unavail fill:#dfe6ee,stroke:#37474f,color:#000
    START(["Passes shared gate"]) --> WHICH{"Which detached option?"}

    WHICH --> GAR["Adapt Your Garage"]
    GAR --> G1{"Garage or outbuilding on the lot?"}
    G1 -- "No" --> GU(["Not available here"]):::unavail
    G1 -- "Yes" --> G2{"Behind the house, and distance to<br/>street answered or known?"}
    G2 -- "Not answered" --> GI(["More information needed"]):::info
    G2 -- "Yes" --> G3{"Rear garage more than 25 ft from<br/>the street?"}
    G3 -- "Yes" --> GC1(["Closer look needed: sprinklers<br/>when it becomes a home"]):::closer
    G3 -- "No" --> G4{"Within 5 ft of house, or under 220<br/>sq ft?"}
    G4 -- "Yes" --> GC2(["Closer look needed"]):::closer
    G4 -- "No" --> G5{"Behind house, under 20 ft<br/>frontage, door over 25 ft?"}
    G5 -- "Yes" --> GC3(["Closer look needed: sprinklers and<br/>firefighter path"]):::closer
    G5 -- "No" --> G6{"Door beyond 150 ft?"}
    G6 -- "Yes" --> GC4(["Closer look needed: fire access<br/>fails"]):::closer
    G6 -- "No" --> GP(["Looks possible"]):::possible

    WHICH --> YARD["Build in Your Backyard"]
    YARD --> Y1{"Lot coverage left at least 330 sq<br/>ft?"}
    Y1 -- "No" --> YN1(["Not supported: no land left"]):::ns
    Y1 -- "Yes" --> Y2{"Workable spot after 5 ft house, 8<br/>ft accessory, 10 ft rear, 3 ft<br/>sides?"}
    Y2 -- "No" --> YN2(["Not supported: no workable spot"]):::ns
    Y2 -- "Yes" --> Y3{"Number of people and behind-house<br/>answered?"}
    Y3 -- "No" --> YI(["More information needed"]):::info
    Y3 -- "Yes" --> Y4{"Coverage after within limit?"}
    Y4 -- "No" --> YC1(["Closer look needed: coverage"]):::closer
    Y4 -- "Yes" --> Y5{"Size within the smaller of 900 sq<br/>ft or house footprint?"}
    Y5 -- "No" --> YC2(["Closer look needed: size"]):::closer
    Y5 -- "Yes" --> Y6{"Fire access: is the only issue<br/>sprinklers?"}
    Y6 -- "Yes" --> YC4(["Closer look needed: sprinklers and<br/>firefighter path"]):::closer
    Y6 -- "No, door beyond 150 ft or other issue" --> YC3(["Closer look needed"]):::closer
    Y6 -- "No issue" --> YP2(["Looks possible"]):::possible
```

Notes:

- **Backyard, sprinklers only:** now returns *Closer look needed*, the same as the other options. Any sprinkler requirement is a closer-look item, because firefighter access behind the house is discretionary.
- Unpaved ground (15%) never changes a result. It sits in the detached "missing" reasons only.
