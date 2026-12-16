# Architecture

## 목표 구성

`선택 Source Provider → SourceBundle → EvidencePlan → 계정별 생성 → 품질 점검 → 계정별 최종본·시각 승인 → MCP/Browser 예약 등록 → 플랫폼 공개 → 결과 확인`

| 계층 | 책임 |
| --- | --- |
| Local Core | 계정·샘플·자산·출처·초안·승인·예약의 버전형 저장과 잠금, 보관 정책 |
| Source Provider | AI 기록, 텍스트/파일, URL, 연결 문서의 선택 읽기·사본·출처 추적 |
| Sample Analyzer | 텍스트·URL·캡처의 일반적 특징 추출, 사용자 검토용 규칙 제안 |
| Planner & Generator | 공통 근거 기획과 계정별 독립 초안, Codex·Claude Code 호스트 모델 호출 |
| Quality Evaluator | 근거 충돌, 필수/선호 규칙, 샘플 재현도, 사용자 평가 기록 |
| Host Adapter | Codex·Claude Code 호출, 진행 상태, 사용량, 이미지 기능 연결. N-035에서 아래 제공자 포트의 선택 구현(`codex`·`claude`)이 된다 |
| Provider Ports (N-035, 설계) | 자료 제공자(글 기획·초안·평가, 선택적으로 표준·참조)와 이미지 제공자(이미지 후보)의 공통 요청·결과 계약. 기본 구현 `handoff`(AI 앱으로 넘기기), 선택 `codex`·`claude`, 2단계 `mcp:<connectorId>`. 모든 결과는 `acceptProviderResult` 한 곳에서 요청 대응·허용 필드 재구성·관리 저장소 경로 재검사를 거친다. 계약은 [Provider Ports](08-provider-ports.md) |
| Local UI & Skill | 같은 Core 계약을 사용하는 동등한 진입점. UI 생성 버튼은 Host Adapter를 호출 |
| Scheduler | 플랫폼 예약 등록 전 대기·실패 건 확인, 선택적 알림, 기한과 재승인 |
| Publisher Adapter | 채널 MCP 예약 능력 확인, 브라우저 폴백, 편집기 값/이미지와 플랫폼 예약 결과 확인 |

Provider Ports는 Source Provider(사용자가 고른 입력 출처 수집)와 다르다. 입력 출처는 근거이고, 제공자 포트는 그 근거로 만든 생성 결과를 받는 입구다. 외부 MCP 서버를 생성 제공자로 붙일 때(2단계)도 Publisher Adapter의 MCP 연결과 같은 등록·지문·서버 단위 허용(N-010)을 쓰되 역할을 섞지 않는다. PostGen 자체 MCP 서버는 Host Adapter의 추가 진입점으로 검토한다. 외부 커뮤니티 MCP 서버는 Publisher Adapter의 한 구현이다. 두 역할을 혼동하지 않는다. 게시 채널별 공식 API/MCP가 실제로 제공하는 예약 기능은 채널마다 검증한다. 사용자가 지정한 MCP 서버도 등록 가능하되 기능과 권한을 먼저 공개하고 서버별로 승인한다. 예약 기능이 없는 즉시 공개 도구는 자동 대체 호출하지 않는다.

실계정 네이버 포스팅은 전용 프로필(`D:\chrome-posting`)과 로컬 디버깅 포트 9333(127.0.0.1)으로 연 포스팅용 크롬에 `next:chrome` 경로로 연결한다(N-014). 이 크롬은 예약 등록 작업을 시작할 때 서버가 직접 열고, 등록 준비부터 결과 확인까지만 포트를 연다. 검토 화면은 포스팅 프로필 밖의 평소 브라우저에서 연다(N-038). 이 경로는 연결할 때마다 디버깅 허용을 묻지 않는다. `next`의 전용 Edge 프로필과 실행 중 Edge 연결은 대체 경로다. Edge 연결은 사용자가 원격 디버깅을 직접 허용해야 한다. 기존 탭은 건드리지 않고 새 편집기 탭에서 계정과 승인본을 다시 읽어 확인한다. PostGen은 자신이 등록 작업용으로 연 포스팅용 크롬만 작업 뒤(성공·실패·취소) 종료하고, 로그인 대기 중에는 재개할 수 있도록 열어 둔다. 이미 9333을 쓰는 브라우저는 종료하지 않고 오류로 작업을 멈추며(N-038), 대체 경로에서 연결한 실행 중 Edge처럼 사용자가 미리 연 브라우저도 종료하지 않는다. 어떤 경로에서도 쿠키를 복사하지 않는다. 원격 주소는 허용하지 않으며 로컬 CDP 대상은 Edge 또는 Chrome(`/json/version`의 `Edg/`·`Chrome/`)만 허용한다. 환경 변수는 `POSTGEN_BROWSER_CDP_ENDPOINT`(예전 이름 `POSTGEN_EDGE_CDP_ENDPOINT`도 읽음).

## 모델과 이미지

N-035 목표 상태에서 모든 설치(기존 작업이 있는 설치 포함)의 기본 글·이미지 제공자는 `handoff`(사용자의 ChatGPT·Claude 웹/앱으로 넘기기)이고 아래 Codex·Claude Code 경로는 선택 제공자다. 아래 설명은 현재 구현이다. 글 생성은 Codex·Claude Code 구독의 호스트 모델을 사용한다. 작업에는 별도의 이미지 호스트 선택을 저장한다. `codex`를 고르면 승인된 이미지 자리마다 Codex CLI `exec --image`에 Assets Manager 원본과 요청서를 전달하고, 생성 파일을 검사해 후보로 보관한다. 사용자가 후보를 미리 보고 `발행`을 선택하면 `afterParagraph` 자리에 함께 연결한다. `manual`은 기존 파일 연결 흐름이다. 직접 API 키를 PostGen에 설정하지 않는다. UI 단독 생성은 후속 단계다. 호출 후 호스트가 제공한 사용량을 표시하고, 제공하지 않은 값은 추정하지 않는다.

사용자의 Assets Manager 표준(N-015, `next/assets-standard.mjs`)을 설정하면(`POSTGEN_ASSETS_CLI`) 초안 생성마다 채널 세트를 라이브러리 명령줄로 받아 초안 프롬프트의 기본 규칙, 선택적으로 실행하는 평가의 자가 점검 항목(`standardChecks`), 이미지 자리마다의 ImageGen 요청서(`/api/images/request`: 표준의 요청서 형식 + 종류별 원본 참조 경로)에 쓴다. 차트·도식은 표준이 가리킨 그래프 원본을, 삽화는 삽화 원본을 첨부한다. 초안은 사용한 세트와 지침 sha256을 `draft.standard`로 남기며, 이 기록이 없으면 검토·발행으로 진행하지 않는다. 표준의 `- **분량**:` 줄에서 읽은 하한(`draft.standard.length`, `skill/postgen/scripts/length-rule.mjs`)으로 초안 저장·수정·평가 때마다 본문 글자 수를 직접 세어 `draft.lengthCheck`에 남기고(줄바꿈과 해시태그만 있는 줄 제외, 표준이 "공백 제외"면 공백도 제외), 미달이면 생성 진단 `length_below_standard`와 검토 화면 경고로 알린다. 경고는 발행을 막지 않는다. 괄호 안 권장 범위와 상한만 있는 채널(X·인스타그램)은 하한 검사를 하지 않는다. N-017의 기본 경로는 독립 글당 모델 호출 한 번이고, 복수 계정에서만 공통 기획을 추가한다. 별도 모델 평가는 `/api/evaluate` 요청 시에만 실행한다. 호출별 사용량은 작업 상태에 저장한다.

## 구현 순서와 기존 코드

기존 `skill/postgen/scripts/profile.mjs`의 Style Profile은 이전 MVP의 지속 설정이다. 계정별 골든 샘플은 별도 레지스트리에 두며 이전 프로필을 묵시적으로 마이그레이션하지 않는다. 작업 상태 Core는 설치된 Skill 안의 `scripts/next-core.mjs`를 단일 구현으로 사용하고 로컬 화면 서버가 이를 재사용한다. `scripts/next-cli.mjs`가 호스트 대화의 작업 진입점이다. 기존 `$postgen` 기본 글쓰기 흐름은 유지한다. 화면과 대화의 동시 쓰기는 revision 충돌로 막으며 편집 중 잠금은 후속 구현이다.
