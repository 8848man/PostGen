# Data Contracts

## 제공자 포트 계약 (N-035)

포트·제공자·요청·결과·검사 계약의 단일 원본은 [Provider Ports](08-provider-ports.md)다. 이 절은 데이터 계약에 닿는 부분만 요약하며, 다르면 08 문서를 따른다.

- 작업 필드: 글 제공자 `textProvider`(`handoff`/`codex`/`claude`)와 이미지 제공자 `imageProvider`(`handoff`/`manual`/`codex`)를 따로 저장한다. `next-settings/v1`의 `textProvider`·`imageProvider`는 다음 작업의 기본값이며 기본은 둘 다 `handoff`다. `textProvider`가 없는 기존 작업은 `model`(`codex`/`claude`)로 읽고, 둘 다 없으면 `handoff`로 읽는다. `imageProvider: manual`은 `handoff`의 결과 가져오기와 같은 경로로 읽는다. 기존 작업의 제공자를 자동으로 바꾸지 않는다. `mcp:<connectorId>`는 2단계 제공자이며 아직 구현하지 않았다.
- `ProviderRequest/v1`: `id`, `jobId`, `campaignId`, `port`(`content`/`image`), `stage`(`plan-and-draft`/`shared-plan`/`draft`/`evaluation`/`image`/`image-check`), `provider`, 조립된 프롬프트, 결과 스키마 ID, 첨부(관리 저장소 경로), 적용 표준 기록(세트·지침 SHA-256), 요청 해시, 생성·만료 시각, 상태(`open`/`completed`/`failed`/`expired`/`cancelled`). 프롬프트는 Core가 제공자와 무관하게 한 번 조립하고 민감값 가림을 적용하며, 가리지 못한 값이 남으면 요청을 만들지 않는다. 연결 비밀·로컬 계정 정보·잠금 토큰·출처 사본의 로컬 절대 경로는 넣지 않는다.
- `ProviderResult/v1`: `requestId`, `provider`, 스키마별 결과 객체, 이미지 결과면 파일 경로 또는 업로드 바이트, 사용량(`ModelUsage`, 없으면 `known: false`와 이유), 완료 시각.
- 결과 검사는 모든 제공자에 대해 Core의 한 지점(`acceptProviderResult`, 08 5절)에서 한다. 열린 요청과 같은 작업·단계의 결과만 받고, 요청 뒤 초안 revision이나 편집 잠금이 바뀌었으면 저장하지 않는다(N-006). 결과 객체는 단계별 스키마의 허용 필드만으로 새로 만들고, 범위를 넘으면 잘라 내지 않고 거절한다. `draft.standard`는 요청에 고정한 표준 기록을 쓰고 결과가 보낸 값은 버린다(N-029와 같은 원칙). 넘기기 결과를 받은 경로는 `resultFormat: json|markdown`으로 작업 진단에 남기고 결과 원문 전체는 저장하지 않는다.
- 이미지 결과 경로는 `realpath`로 풀어 제공자가 선언한 출력 루트 안의 일반 파일일 때만 받고, 형식·크기 검사 뒤 관리 저장소에 사본을 만들어 후보로 쓴다(08 5.3).
- 검사 실패는 자동 재시도·재생성으로 잇지 않는다(N-017). 실패 사유는 단계 이름과 함께 작업 진단에 남기고 결과 원문 문장은 오류 메시지에 넣지 않는다.

## 넘기기 서버 동작 (N-035)

| 경로 | 입력 | 결과·상태 |
| --- | --- | --- |
| `POST /api/handoff/request` | `jobId`, 선택 `stage: evaluation` | 열린 글·평가 요청을 재사용하거나 생성한다. `request.id`, `stage`, 복사할 `prompt`, 출처 범위를 돌려준다. |
| `POST /api/handoff/accept` | `requestId`, `text` | JSON 코드 블록 또는 초안 단계의 고정 제목 Markdown을 검사하고 기획·초안과 사용량 미확인 기록을 저장한다. 실패하면 요청은 열린 채로 둔다. |
| `POST /api/handoff/cancel` | `requestId` | 열린 요청을 취소한다. |
| `POST /api/handoff/image/request` | `jobId`, `imageId` | 승인된 이미지 제안의 요청서와 참조 그림 목록을 돌려준다. |
| `POST /api/handoff/image/accept?requestId=…` | `image/png` 바이트 본문 | 15 MB 이하 PNG의 메타데이터를 제거해 관리 저장소에 미검수 후보로 넣는다. 사용자가 미리 보고 확인하기 전에는 글에 연결하지 않는다. |
| `POST /api/text/provider`, `POST /api/images/provider` | `jobId`, `provider` | 초안 단계에서 제공자를 바꾼다. 열린 넘기기 요청은 취소하고 기존 초안은 유지한다. 이미지 제공자는 미검수 후보가 있을 때 바꿀 수 없다. |

모든 경로는 로컬 서버 토큰과 동일 출처 검사를 사용한다. 글 요청은 작업의 초안 revision과 공통 기획을 고정하고 14일 뒤 만료한다. 이미지 요청은 초안 revision을 고정한다. `handoff` 사용량은 `known: false`, 이유 `handoff`로 기록한다. 기존 작업의 `model`은 `textProvider`가 없을 때 호환 값으로 읽는다.

`GET /api/recommended-setup`은 인증된 로컬 화면에 `ready`, `total`, 항목별 `id`·`ready`를 반환한다. 점검은 설정·작업 상태를 저장하지 않는다. 포스팅용 Chrome은 로컬 디버깅 연결 응답, Codex·Claude Code는 실행 파일과 로그인 파일의 존재, Assets Manager는 설정된 CLI 파일, MCP는 등록 서버의 허용 기록을 확인한다. 파일과 허용 기록은 실제 로그인 유효성이나 도구 실행 성공을 보장하지 않으므로 화면에 그 한계를 알린다.

모든 지속 객체는 `schemaVersion`, 안정적 ID, `revision`, 생성·수정 시각을 가진다. 시간은 ISO 8601 UTC로 저장하고 화면에서 사용자 시간대로 표시한다. 버전 변경은 명시적 마이그레이션을 요구한다. 실제 필드 이름과 검증 구현은 각 단계에서 이 문서에 맞춰 확정한다.

| 객체 | 필수 의미 |
| --- | --- |
| `AccountProfile/v1` | 채널, 계정 식별자, 기본 목표, 대표 샘플 ID, 자산 ID 목록. 인증 비밀은 포함하지 않음 |
| `GoldenSample/v1` | 계정 ID, 입력 유형·위치, 사용 권한 선언, 승인 상태, 필수·선호 규칙, 원본/추출 규칙 버전 |
| `VisualAsset/v1` | 계정 ID, 종류(캐릭터/오브젝트 등), 자산 위치, 외형 유지 특징, 사용 권한 선언 |
| `SourceBundle/v1` | 사용자가 선택한 출처 ID 목록, 원본 사본, 출처 유형·위치·수집 시각, 읽기 오류 |
| `EvidencePlan/v1` | 핵심 주장, 출처 참조, 충돌, 계정 공통 기획. 로컬 경로·세션 ID를 게시 페이로드에 넣지 않음 |
| `AccountDraft/v1` | 계정 ID, 독자, 목표, 샘플/규칙 버전, 본문·이미지 제안, 주장별 근거, 자동 점검·사용자 평가 |
| `AccountDraft/v1` 제목·태그 확장 | 프로젝트 표시명은 작업에 저장한다. 초안 제목은 확인된 프로젝트의 `[프로젝트명] ` 접두어를 한 번만 포함한다. 태그는 중복 없는 문자열 최대 5개이며 기존 초안의 미설정 태그는 빈 목록으로 읽는다 |
| 볼트 원문 캠페인(N-028) | 생성 시점의 등록 계정 ID마다 같은 `campaignId`의 작업을 정확히 하나 만든다. 원문과 근거 기획은 공통이고 본문·소제목·태그·이미지 제안·표준 세트는 계정별이다. 누락 계정 보완은 기존 작업을 변경하지 않고 해당 계정의 `selected` 작업만 만든다. 이미 포함된 계정은 다시 만들지 않는다 |
| `PublicationPreparation/v1` | 계정별 승인본 ID, 예약 시각, 만료 시각, 상태, 편집기 읽기 결과, 업로드 검증, 최종본 차이, 게시 URL |

선택 채널 발행 창에서 정한 시각은 예약 등록 전에도 작업의 `plannedPublishAt`(UTC ISO 8601)에 저장한다. 예약이 시작되면 기존 `schedule.at`이 실제 예약 목표 시각이다. 채널별 기본 시각은 `next-settings/v1`의 `publishTimes`에 로컬 `HH:mm` 10분 단위로 저장한다. SNS 채널에는 두 시각을 지정하지 않는다.

N-034의 `next-settings/v1.autoSchedule`은 `{ enabled, accounts: { <accountId>: { slots: [HH:mm] } } }`이며 기본 `enabled=false`다. 채널별 하루 상한은 네이버 3·티스토리 2로 고정한다. 슬롯은 로컬 10분 단위이며 07:00 이상 23:00 미만이다. `plannedPublishMeta`는 `{ source: auto|manual, ruleVersion, backlog, batchId, previousAt }`로 배정 출처와 되돌릴 값을 기록한다. 자동 배정 미리보기는 상태·설정 revision과 함께 제시하고, 저장 시 동일 revision과 슬롯 결과를 다시 검사한다. 등록된 예약은 되돌리기 대상이 아니다. "`발행` 승인 전에는 등록하지 않는다"는 N-036 뒤 "`예약 등록 시작` 전에는"이다.

## 자동 발행 (N-037, 2·4단계 코드 구현·실계정 비활성)

- 설정: `next-settings/v1.autoPublish = { accounts: { <accountId>: { enabled, slots: [HH:mm] } }, modelTransfer, notify }`. 단위는 게시 계정이고 기본 `enabled=false`, 기본 `slots`는 `07:00`·`15:00`이다. `modelTransfer = { service: 'codex', approvedAt, scope: 'queued-sources' }`는 사람이 승인한 모델 전송 범위(대기열 원문 → Codex(OpenAI)만)다. 채널이 꺼져 있으면(`channels`, N-032) 그 채널 계정의 스위치는 효과가 없다. 자동 계정은 `autoImageCheck`가 켜져 있어야 한다.
- 대기열: 사람이 넣은 원문만 담는다. 자동 슬롯은 대기열 밖의 볼트 파일을 읽지 않는다.
- 작업 기록: 자동 글은 새 상태 없이 `approved`(자동 검사 통과, 보류 창)로 두고 `job.autoPublish = { slotAt, holdUntil, source: 'auto-publish', checks: [...] }`를 남긴다. `job.approval`과 `job.schedule`의 `source`도 `auto-publish`다. `holdUntil`(공개 1시간 전)이 지나면 서버가 `scheduleJob` → `/api/start` → `/api/prepare-browser`를 부른다.
- 보류는 `approved → draft`(사유 `held`, 메모 선택), 취소는 기존 `cancelJob`이다. `사람 확인 필요`는 `draft` + `job.autoPublish.blocked = { reason }`이다. 연속 2회 실패로 스스로 멈춘 계정은 스위치를 끄고 사유를 설정에 남긴다.
- 평가: `job.feedback = { rating: 'good'|'ok'|'bad', note, at }`. 규칙 변경 제안은 계정 레지스트리 옆 `rule-proposals`(제안·근거 작업 ID·상태)에 두고, 사람이 승인하면 기존 골든 샘플 규칙 버전 고정 경로로 새 버전을 만든다. 자동 반영하지 않는다.
- 구현: `rule-proposals.json`에 계정·대표 샘플 ID/버전·근거 작업 ID/평가 시각·제안 상태를 저장한다. 평가 5건 또는 첫 평가 후 7일에 제안을 요청할 수 있으며 제안 시 제목·평가·메모·기존 규칙만 모델에 보낸다. 승인 전에 근거 평가와 대표 샘플 버전이 그대로인지 검사한다. 사람이 편집한 최종 규칙은 기존 샘플의 출처·권한을 이어받은 새 승인 샘플에 고정하고 대표 샘플을 그 버전으로 바꾼다.
- 휴대폰용 경로는 PC 검토 화면과 다른 경로·기기별로 폐기할 수 있는 토큰을 쓰고 Tailscale 사설망 주소에만 연다. 허용 동작은 미리 보기·보류·취소·계정 자동 발행 끄기·평가 입력이다. 포스팅용 크롬의 9333 포트는 PC 밖에 열지 않는다(N-038).
- 알림은 n8n으로 계정·슬롯·이유·조치 한 줄만 보내고 본문·출처를 넣지 않는다.
- 구현된 휴대폰 서버는 `POSTGEN_TAILNET_IP`가 실제 네트워크 인터페이스의 Tailscale IPv4 주소일 때만 해당 주소의 `POSTGEN_MOBILE_PORT`(기본 8787)에 따로 바인딩한다. PC 서버는 계속 loopback에만 연다. PC 화면의 기기 관리에서 만든 토큰은 최초 한 번만 보여 주며 서버에는 SHA-256 해시만 남긴다. 폐기된 기기 토큰은 즉시 거절한다. 휴대폰 응답에는 자동 발행 글의 미리 보기와 위 동작에 필요한 필드만 담는다.
- n8n 알림은 `POSTGEN_N8N_WEBHOOK_URL`이 설정된 때에만 보낸다. HTTPS(또는 같은 PC의 HTTP)로 고정된 `event/account/slot/reason/action` 필드만 전송한다. 웹훅 주소와 토큰은 작업 데이터·알림 본문에 넣지 않는다.
- 모든 자동 동작은 `next/activity.mjs` 활동 기록에 남긴다.

## 상태와 불변식

- 샘플 규칙은 `proposed → approved`로 전환한다. 미승인 규칙은 기본값으로 사용하지 않는다. `required`와 `preferred`를 구별한다.
- 초안은 계정별 개별 revision을 갖는다. 승인 시점의 내용·이미지·샘플 규칙 버전을 스냅샷으로 고정한다. 수정하면 재승인한다.
- `draft.standard`의 세트와 지침 SHA-256이 없으면 화면은 `지침 적용 확인 필요`로 표시한다. 명시 확인 없는 검토·승인 요청은 이 초안을 거절한다. `초안 승인`을 누르면 `표준 확인이 안된 글입니다. 승인하시겠습니까?` 확인 다이얼로그를 띄우고, 사용자가 승인을 선택한 경우에만 `standardUnverifiedAcknowledged: true`로 승인 API를 호출한다(N-036). 서버는 이 명시 확인이 없으면 거절하고, 있으면 승인 기록에 남긴 뒤 기존 이미지·출처 검사를 거친다. 자동 발행 슬롯은 이 확인을 대신하지 않는다(N-037). 화면 편집은 기존 지침 기록을 보존하고 클라이언트가 보낸 지침 기록으로 바꾸지 않는다.
- `AccountDraft`의 편집 잠금은 작업 ID별로 두며, 소유자 토큰·만료 시각을 로컬 잠금 파일에 보관한다. 화면은 수정 입력 전에 잠금을 얻고 저장·취소 후 해제한다. 잠금 유효 기간은 30분이며 만료 뒤 다른 작성자가 획득할 수 있다. 저장은 유효한 토큰과 읽을 때의 초안 revision을 요구한다. 토큰이 없거나 만료됐거나 revision이 달라지면 쓰기를 거절하고 새로고침을 안내한다. Skill CLI의 쓰기도 동일한 잠금 검사를 통과해야 한다. 잠금 파일은 게시 페이로드에 포함하지 않는다.
- `jobs.json`의 모든 저장은 파일 단위 배타 잠금 안에서 현재 전체 revision을 재확인한 뒤 임시 파일을 교체한다. 편집 잠금의 획득·해제 역시 이 잠금 안에서 처리해 저장과 경합하지 않게 한다. 비정상 종료로 남은 파일 잠금은 만료 후 복구한다. 잠금 실패는 자동 덮어쓰기나 무한 재시도가 아니라 명시적 오류다.
- 새 플랫폼 예약 작업은 `approved → awaiting_registration → preparing → ready_to_register → submitting → registered → verification_due → published`로 진행한다. 편집 내용이 승인본과 다르면 `review_required`, 등록 결과가 불명확하면 `unknown`으로 둔다. `unknown`은 자동 재제출하지 않는다. 이전 로컬 예약 데이터의 `scheduled`·`due`는 읽을 수 있지만 새 작업은 만들지 않는다. `published`는 화면 증거 또는 사용자가 입력한 게시 URL의 출처를 기록한다. 플랫폼 예약이 확인된(`registration.verified`) `registered`·`verification_due` 작업은 예약 시각이 지나면 사용자의 다른 조치가 없어도 `published`(`publication.source=implicit`, `postUrl` 없음, 이전 상태 기록)로 처리한다. 사용자는 이를 `발행 안 됨으로 되돌리기`로 `verification_due`에 돌려놓을 수 있고, 그 작업은 새 예약이 확인되기 전까지 다시 암묵 처리하지 않는다. 암묵 발행 작업에도 공개 URL을 기록하면 `source=user`로 바뀐다. `unknown`처럼 예약이 확인되지 않은 작업은 암묵 처리하지 않는다.
- 브라우저 자동 입력·예약 등록은 단계(편집기 확인, 제목 입력, 본문 입력, 소제목 서식, 입력 내용 확인, 이미지 업로드, 예약 시각·태그 설정, 발행 버튼 확인 등)마다 편집기 탭을 앞으로 가져온 뒤 실행한다. 보이지 않는 탭은 크롬이 렌더링을 멈춰 클릭이 시간 초과로 실패하기 때문이다. 실패하면 단계 이름을 붙인 오류를 작업의 `automationError`(단계, 오류 메시지, 당시 상태, 시각)에 저장하고 화면 카드에 계속 표시한다. 편집기 검수가 통과하거나 예약이 확인되면 이 기록을 지운다. 오류 메시지에는 본문 문장을 넣지 않고 줄 번호만 적는다.
- 티스토리 본문은 일반 텍스트 초안을 소제목(`h2`·`h3`)·목차·목록·굵게·색 강조가 든 HTML로 바꿔 편집기 HTML 입력으로 넣고, 다시 읽은 문단·소제목·목록 항목의 순서·글자·강조가 승인 본문과 같을 때만 다음 단계로 간다(N-027). 다르면 차이 난 블록 번호만 적고 멈춘다.
- `cancelled`·`failed` 작업의 재시도는 초안으로 되돌리며 기존 승인·예약·편집기·제출 결과를 지운다. 수동 발행 체크는 `publication.source=manual`, 체크 시각, 이전 상태를 기록한다. 이때 `postUrl`은 없어도 되며 사용자 자기 신고로 표시한다. 체크 해제는 이전 상태로 복원한다. 이미 플랫폼 제출이 시작됐거나 예약 영수증이 있는 작업에는 수동 체크를 허용하지 않는다. 이 경로는 새 플랫폼 제출을 수행하지 않는다.
- MCP 서버 등록 시 제공 도구와 권한 범위를 사용자에게 보여주고 서버 단위로 허용한다. 제공 기능이 바뀌면 새 기능을 자동 허용하지 않으며 재검토한다. 즉시 게시 기능은 첫 출시 자동 호출 대상이 아니다.
- 연결 비밀은 콘텐츠 JSON, 로그, 모델 프롬프트에 넣지 않는다. 데이터는 로컬에 저장한다. 모델·MCP로 보내는 자료의 범위와 비용을 실행 전에 표시한다.
- 선택한 AI 작업 기록과 기타 출처 사본, 기획·초안·이미지 장면 설명, 작업 진단과 오류 메시지의 알려진 비밀값·개인 식별자는 저장 전에 `[REDACTED:종류]`로 치환한다. 기존 작업의 출처·초안은 승인, 예약 설정, 제출 직전에 다시 검사하고 미가림 값이 남으면 거절한다. 초안 저장 요청의 이미지 객체는 제안 필드만 받고 기존에 서버가 관리하던 후보·연결 메타데이터만 같은 이미지에 보존한다.
- Codex 텍스트 생성은 사용자 설정과 로컬 명령·편집 도구를 비활성화하고 빈 임시 작업 폴더에서 실행한다. 브라우저 이미지 업로드는 매 호출 직전에 관리 저장소 안의 실제 파일 경로, 형식과 크기를 재검사한다. 공개 URL 출처는 DNS 고정 요청에 앞서 특수·비공개 IPv4/IPv6 대역을 거절한다.
- 초안 생성은 호스트 구독으로 수행하므로 PostGen 화면에서 요청 전 금액을 계산하지 않는다. 사용량은 호스트 호출이 끝난 뒤 제공된 값을 사용한다.
- 텍스트 생성이 끝나면 호출별 실제 사용량을 `ModelUsage`로 정규화해 응답에 담고 해당 작업에 영속 저장한다. 각 항목은 호출 ID, 시각, 단계(`plan-and-draft`/`shared-plan`/`draft`/`evaluation`), 실행 경로, 입력·캐시 입력·출력 토큰, 구독 한도 사용률을 가진다. 다시 생성해도 이전 호출 기록을 보존하고 글별·묶음별 합계를 조회한다. 캐시 입력은 입력 토큰의 부분집합이며 총합에 다시 더하지 않는다. 구독 한도 사용률은 Claude Code CLI의 `stream-json` 출력에 있는 `rate_limit_event`의 5시간·7일 창 `utilization`을 백분율로 바꿔 쓰며, 여러 호출 중 마지막 값을 작업의 최신 상태로 본다. Codex CLI의 `exec --json` 출력은 한도 정보를 주지 않으므로 토큰만 표시하고 한도는 `확인 불가`로 표시한다. 세션 기록 파일 같은 비공식 경로는 읽지 않는다. 사용량을 받지 못한 호출은 `확인 불가`로 두고 0으로 합산하지 않는다. 완료 전에 중단돼 사용량을 받지 못한 호출도 합계가 완전하지 않다고 표시한다. 사용량은 진단 정보이며 게시 페이로드에 넣지 않는다.
- 기본 초안 생성은 독립 글당 호스트 호출 1회이며, 같은 자료를 여러 계정에서 공유할 때만 공통 기획 호출 1회를 묶음에 추가한다. 별도 모델 평가는 사용자 요청 또는 품질 기준선 측정에만 실행한다. 응답 스키마, 출처 ID, 본문·소제목 관계와 지침 세트·해시는 모델 호출 없이 검사한다. 실행 전에 실제 선택 단계와 예상 호출 수를 보여주고, 재생성·재평가를 자동 반복하지 않는다.
- 작업마다 글 제공자와 이미지 제공자를 따로 저장한다(위 "제공자 포트 계약"). 기존 작업에 이미지 제공자가 없으면 `manual`로 읽는다. 이미지 제공자가 `codex`일 때 Codex 이미지 호출은 승인된 이미지 ID와 자리, 요청서, 원본 참조 경로를 사용한다. 출력 경로는 해당 CLI 실행의 `generated_images/<thread_id>` 안에서만 받고, PNG·JPEG·WebP 파일의 형식·크기(최대 15 MB)를 검사해 로컬 사본을 후보로 저장한다. 설정된 자동 시각 점검은 후보와 원본을 Codex에 보여 준 구조화된 통과 여부·이유이며, 실패 시 최대 생성 횟수까지 재시도한다. 각 생성·점검 호출의 텍스트 토큰과 결과를 이미지 이력에 남긴다. 점검 오류는 통과로 취급하지 않는다. 후보는 `초안 승인` 전에는 `generatedPath`가 아니다. `초안 승인`(N-036, 구현 전에는 최종 발행)은 후보를 해당 이미지 ID의 `afterParagraph` 자리에 연결하고, 실패한 자동 점검의 수용도 함께 기록한다. 이미지 자체 사용량과 구독 한도를 받지 못하면 `known: false`와 이유를 반환한다. 금액이나 토큰을 임의로 채우지 않으며 직접 API 가격표를 사용하지 않는다.
- 이미지 제안의 `kind`는 `illustration`·`chart`·`diagram`이다. 이전 초안에 `kind`가 없으면 장면 설명에서 차트·도식 여부를 판별한다. 이미지 요청서는 Assets Manager 표준의 차트·도식 참조 규칙 또는 요청서의 차트·도식 참조를 읽는다. 차트·도식에는 해당 그래프 원본만, 삽화에는 나머지 삽화 원본만 전달한다. 차트·도식 원본이 없으면 조용히 삽화로 대체하지 않고 오류를 낸다.
- 이미지 재생성 요청은 이미지 ID, 화면에 보이는 이전 이미지 경로, 최대 2,000자의 추가 지침을 받는다. 서버는 경로가 현재 후보 또는 연결된 이미지와 일치하는지 확인하고 해당 파일을 생성 호출의 첨부 이미지에 추가한다. 재생성 후보가 연결된 이미지와 공존할 수 있으며 후보 폐기는 기존 이미지를 보존한다. 후보 확정 또는 `초안 승인`은 새 후보로 교체한다.
- 이미지별 `afterParagraph`는 공백을 제외한 본문 줄의 1부터 마지막 줄까지로 검증한다. 초안 상태에서 위치를 바꿀 수 있고 초안 revision을 올린다. 후보 또는 연결된 이미지의 위치 변경은 파일을 버리거나 다시 생성하지 않는다. 초안 승인은 모든 제안 이미지 파일이 존재하고 모든 위치가 유효할 때만 허용한다. 초안의 이미지 호스트 변경은 미검수 후보가 없는 경우에만 허용한다.
- 승인과 예약 등록 시작은 따로 기록한다(N-036, 구현 전에는 `publishDraftReservation`이 둘을 한 번에 한다). `approveDraft`(`draft → approved`)는 공개 시각을 뺀 발행 검사(주장 충돌 확인, 이미지 파일 존재, `settleImagePosition` 보정 뒤 배치 위치, 소제목 일치, SNS 글자·이미지 한도)와 이미지 처리(후보 연결, 실패한 자동 점검 수용)를 맡는다. 옵션은 `{ conflictAcknowledged, standardUnverifiedAcknowledged, channel }`이다. `job.approval`은 내용 승인이며 기존 필드(`at`, `draftRevision`, `conflictAcknowledged`, 선택 `standardUnverifiedAcknowledged`)에 `imageCandidatesConnected: [imageId]`, `failedChecksAccepted: [imageId]`를 더한다. `scheduleJob`은 `approved`에서만 공개 시각을 승인해 `awaiting_registration`으로 옮기고 `job.schedule`에 `approvedAt`(예약 등록 시작 시각)과 `source`(`manual`·`auto`·`auto-publish`)를 남긴다. `schedule.expiresAt`은 이때부터 센다. SNS는 `scheduleJob`의 `manualPost` 경로다. 화면의 `예약 등록 시작`은 `/api/schedule` 뒤 `/api/start`·`/api/prepare-browser`를 잇는다. `/api/publish-reservation`과 `publishDraftReservation`은 없애고 `scripts/open-review.mjs`의 옛 화면 검사 문자열을 새 API로 바꾼다. `schedule.approvedAt`이 없는 기존 작업은 `approval.at`에 내용과 시각을 함께 승인한 것으로 읽고 마이그레이션 쓰기는 하지 않는다. `awaiting_registration`은 플랫폼 예약 등록의 시작이지 등록 성공이 아니다. 등록 결과는 플랫폼 영수증을 읽어 따로 확정한다.
- 원본·중간 결과의 보관 기간은 1~3개월이고 기본 3개월이다. 앱 실행 시 및 실행 중 하루 1회 모든 작업의 만료 원본 사본·공통 근거 기획·진단 기록을 활성 작업에서 제거한다. 제거 자료는 작업 ID와 제거·영구 삭제 시각을 기록해 14일 동안 복원할 수 있고, 이후 영구 삭제한다. 복원한 자료는 14일간 재정리하지 않는다. 초안 본문·이미지·URL·평가 및 계정 샘플·자산은 유지한다. 앱이 실행되지 않는 동안 정리는 진행되지 않는다.

## 현재 구현과 남은 검증

X 계정의 `account-registry/v1` 선택 필드 `xUserId`에는 숫자 사용자 ID만 저장한다. 첫 연결은 등록 사용자명과 X 프로필 링크가 일치할 때만 허용하며, 연결 후 `twid`에서 ID를 읽으면 저장된 ID와 대조한다. ID를 읽지 못하면 프로필 링크로 확인하고, 둘 다 실패하면 작성 창 입력을 멈춘다.

X 계정 등록 화면과 CLI는 프로필 주소(`https://x.com/Lattatui`)를 안내한다. `x.com`·`twitter.com` 및 `www`·`mobile` 하위 도메인의 HTTPS 주소에서 단일 사용자명 경로만 받으며 끝 슬래시와 쿼리는 허용한다. 다른 경로와 이메일은 거절하고, 주소에서 추출한 사용자명만 `handle`에 저장한다. 기존 사용자명 등록 계정과 사용자명 직접 입력은 계속 지원한다.

`account-registry/v1`은 계정·샘플·자산의 메타데이터, 승인, 대표 샘플을 저장하고 `postgen-next/v1` 작업은 선택 출처 사본, 계정별 초안과 상태 전이를 저장한다. 초안별 편집 잠금과 저장 직렬화, 14일 복원 보관·영구 삭제는 합성 테스트를 통과했으나 장시간·실사용 경합과 실제 데이터 복원은 미검증이다. Codex CLI로 참조 원본을 첨부한 이미지 실생성은 확인했으나, PostGen 화면을 통한 전체 이미지 생성·검수와 실제 사용량 표시는 추가 검증이 필요하다. 승인 당시 샘플 규칙의 불변 스냅샷과 게시 URL 자동 확인도 남아 있다. 구현 상태는 [단계별 범위](02-delivery-scope.md)를 따른다.
