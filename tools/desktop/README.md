# OSS 데스크톱 앱

[통합 탐지 대시보드](../../deploy/dashboard/README.md)를 `node tools/monitor.cjs local`(로컬 SQLite 모드)로 띄워 Electron 창에서 보여 줍니다. 창을 닫으면 대시보드 서버도 함께 종료됩니다.

## macOS 앱 만들기

```bash
bash tools/desktop/build.sh
```

`node:sqlite`를 지원하는 Node.js가 필요합니다. 스크립트가 하는 일은 다음과 같습니다.

1. Electron을 설치하고 `dashboard-icon.png`(방패와 레이더 그림)로 앱 아이콘을 만들어 `build/OSS.icns`로 변환합니다. 그림의 둥근 사각형을 잘라 macOS 아이콘 격자(1024 px 중 824 px)에 맞추고, 16·32 px에서는 여백을 줄입니다. 아이콘을 바꾸려면 이 파일을 교체하고 다시 빌드하세요.
2. 저장소 경로와 Node.js 경로를 `app-config.json`에 기록합니다. Finder에서 연 앱은 셸의 `PATH`를 모르기 때문입니다.
3. `OSS.app`을 만들고 ad hoc 서명합니다.
4. 앱을 바탕화면(`~/Desktop/OSS.app`)에 둡니다. 더블클릭하면 실행됩니다. 이 스크립트가 만든 이전 `OSS.app`이나 링크만 교체하고, 같은 이름의 다른 앱이 있으면 중단합니다.

저장소나 Node.js를 옮기면 다시 빌드하세요.

## 개발 중 실행

```bash
cd tools/desktop && npm install && npm run icon && npm start
```

`AAD_REPO_ROOT`, `AAD_NODE`로 저장소와 Node.js 경로를 바꿀 수 있습니다. DB 경로 등 나머지 환경변수는 `monitor.cjs`와 같습니다.
