// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ruyari Cupcake — https://github.com/ruyari-cupcake/cupcake-provider-manager-ipc
// CPM 연동 예제 (RisuAI 플러그인 API 3.0)
// 이 파일을 내 플러그인 코드에 붙여 넣고 createCpmClient()를 한 번만 호출하세요.
// 플러그인 머리말에 `//@allowed-ipc Cupcake_Provider_Manager`를 넣으세요.
// CPM도 내 플러그인에 조회와 구독을 허용해야 합니다. 사용법은 README.md에 있습니다.

/**
 * @param {object} [options]
 * @param {(event: object) => void} [options.onMetadata]  이 함수를 지정하면 구독을 시작합니다. 사용자가 알림을 켜면 요청 정보가 올 때마다 실행됩니다(CPM 1.102.107 이상).
 * @param {(reply: { enabled: boolean }) => void} [options.onSubscribed]  구독 답장이 올 때마다 실행됩니다. enabled는 답장 시점의 알림 설정입니다.
 */
function createCpmClient(options = {}) {
    // RisuAI가 알려 준 발신자 이름이 CPM의 플러그인 이름과 같을 때만 메시지를 받습니다.
    const CPM_NAME = 'Cupcake_Provider_Manager';
    const CHANNEL = {
        USAGE_REQUEST: 'cpm:request-usage',
        USAGE_REPLY: 'cpm:request-usage-response',
        SUBSCRIBE: 'cpm:metadata-subscribe',
        SUBSCRIBE_REPLY: 'cpm:metadata-subscribe-response',
        UNSUBSCRIBE: 'cpm:metadata-unsubscribe',
        EVENT: 'cpm:request-metadata',
    };
    // CPM이 준비되기 전에 보낸 요청은 사라집니다. 첫 답장이 올 때까지 3초마다 다시 신청합니다.
    const SUBSCRIBE_RETRY_MS = 3000;
    // CPM을 다시 불러오면 구독 목록이 비므로 이후에도 1분마다 다시 신청합니다.
    const RESUBSCRIBE_MS = 60000;
    // 조회 답장이 5초 안에 오지 않으면 빈 배열을 돌려줍니다. CPM의 기록은 그대로 남습니다.
    const USAGE_TIMEOUT_MS = 5000;

    const pendingUsage = new Map();
    let counter = 0;
    let subscribed = false;
    let timer = null;
    let stopped = false;

    const newId = (prefix) => `${prefix}-${Date.now().toString(36)}-${++counter}`;
    const fromCpm = (meta) => meta && meta.sender === CPM_NAME;
    const send = (channel, data) => {
        // CPM이 없거나 메시지를 보내지 못해도 내 플러그인은 계속 동작합니다.
        Promise.resolve()
            .then(() => risuai.postPluginChannelMessage(CPM_NAME, channel, data))
            .catch(() => {});
    };

    // API 3.0의 risuai 함수는 모두 Promise를 돌려줍니다. 답장을 받을 함수를 다 등록한 뒤에 요청을 보냅니다.
    const ready = Promise.all([
        risuai.addPluginChannelListener(CHANNEL.SUBSCRIBE_REPLY, (data, meta) => {
            if (!fromCpm(meta) || !data || data.ok !== true) return;
            subscribed = true;
            if (options.onSubscribed) options.onSubscribed({ enabled: data.enabled === true });
        }),
        risuai.addPluginChannelListener(CHANNEL.EVENT, (data, meta) => {
            if (!fromCpm(meta) || !data || data.v !== 1) return;
            if (options.onMetadata) options.onMetadata(data);
        }),
        risuai.addPluginChannelListener(CHANNEL.USAGE_REPLY, (data, meta) => {
            if (!fromCpm(meta) || !data) return;
            const waiting = pendingUsage.get(data._reqId);
            if (!waiting) return;
            pendingUsage.delete(data._reqId);
            clearTimeout(waiting.timer);
            waiting.resolve(Array.isArray(data.requests) ? data.requests : []);
        }),
    ]);
    ready.catch((err) => console.warn('CPM 연동을 준비하지 못했습니다:', err));

    const subscribeLoop = () => {
        if (stopped) return;
        send(CHANNEL.SUBSCRIBE, { _reqId: newId('subscribe') });
        timer = setTimeout(subscribeLoop, subscribed ? RESUBSCRIBE_MS : SUBSCRIBE_RETRY_MS);
    };
    if (options.onMetadata) ready.then(subscribeLoop, () => {});

    /** 최근 메인 요청을 최대 20건까지 가져옵니다. 기록이 없거나 답장이 늦으면 빈 배열을 돌려줍니다. */
    function fetchRecentRequests() {
        return ready.then(() => new Promise((resolve) => {
            const _reqId = newId('usage');
            const waitTimer = setTimeout(() => {
                pendingUsage.delete(_reqId);
                resolve([]);
            }, USAGE_TIMEOUT_MS);
            pendingUsage.set(_reqId, { resolve, timer: waitTimer });
            send(CHANNEL.USAGE_REQUEST, { _reqId });
        }), () => []);
    }

    /** 재구독을 멈추고 CPM에 구독 해제를 요청합니다. */
    function stop() {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        if (options.onMetadata) send(CHANNEL.UNSUBSCRIBE, {});
    }

    // RisuAI가 플러그인을 종료할 때 stop()을 실행합니다.
    Promise.resolve().then(() => risuai.onUnload(stop)).catch(() => {});

    return { fetchRecentRequests, stop };
}
