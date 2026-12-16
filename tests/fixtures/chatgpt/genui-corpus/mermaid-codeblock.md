<CodeBlock language="mermaid">flowchart TB
    U([User requests export]) --> A[Retrieve conversation]

    subgraph NORMALIZE["1. Conversation normalization"]
        A --> B{Message type}
        B -->|Ordinary text| C[Preserve Markdown]
        B -->|GenUI markup| D[Visual extraction]
        B -->|Attachments| E[Collect file references]

        D --> F{Visual type}
        F -->|SVG| G[Parse template]
        F -->|Image search| H[Read image metadata]

        G --> I{Expressions supported?}
        I -->|Yes| J[Evaluate within budget]
        I -->|No| K[Preserve inert source]

        J --> L{Valid safe SVG?}
        L -->|Yes| M[Rasterize PNG]
        L -->|No| K
    end

    subgraph FILES["2. Attachment processing"]
        H --> N{Allowed image host?}
        N -->|No| O[Mark unavailable]
        N -->|Yes| P[Fetch with timeout]

        P --> Q{Response valid?}
        Q -->|Yes| R[Detect image format]
        Q -->|Retryable| S[Wait with exponential backoff]
        Q -->|Permanent error| O
        S --> P

        M --> T[Attachment collection]
        R --> T
        K --> T
        E --> T
    end

    subgraph OUTPUT["3. Output rendering"]
        C --> V[Render conversation]
        T --> V
        O --> V

        V --> W{Output format}
        W -->|Markdown| MD[Markdown renderer]
        W -->|HTML| HTML[HTML renderer]
        W -->|Word| DOCX[DOCX renderer]
        W -->|JSON| JSON[JSON serializer]

        MD --> X[Write export]
        HTML --> X
        DOCX --> X
        JSON --> X
    end

    X --> Y{All required files saved?}
    Y -->|Yes| Z([Successful export])
    Y -->|No| ERR([Export with warnings])

    classDef process fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef decision fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef success fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef failure fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    classDef fallback fill:#f3e8ff,stroke:#9333ea,color:#581c87

    class A,C,D,E,G,H,J,M,P,R,T,V,MD,HTML,DOCX,JSON,X process
    class B,F,I,L,N,Q,W,Y decision
    class U,Z success
    class O,ERR failure
    class K,S fallback</CodeBlock>
