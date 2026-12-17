# DbD Tally Japanese copy review

I reviewed the 528 Japanese interface strings and the full and compact Japanese templates for participant messages and audience results. I checked the wording against source code and existing output examples. This is a language review. Screen fit and official killer and map spellings are outside its scope.

The implemented hierarchy is 対戦 → セット → 試合. Each set contains 第1試合 and 第2試合. The original proposals below predate this terminology change. Use キラー側 for the team and 使用キラー for the character when both appear. Keep ディレイ in broadcast controls and 実況者 for the caster role.

> **Final output example**
>
> 【準決勝】第1セット・第1試合の結果｜キラー側：アルファ（フックステージ：8／初吊り：4）｜サバイバー側：Bravo（発電機：3）

## Original review of generated text

Examples from [the templates](packages/core/src/text.ts) using sample teams. The full matchup result 【準決勝】アルファ 1-0 Bravo｜アルファの勝利！ and the call heading 【カップ｜試合案内】準決勝 already read naturally.

| Lines | Current example | Suggested example | Reason |
|---|---|---|---|
| 91, 237, 251 | 第1試合：アルファが先にキラー | 第1試合：アルファが1本目のキラー側を担当します | Complete the instruction for participants. The same sentence also works on its own. |
| 70–71, 162–163, 241 | キラー：アルファ／サバイバー：Bravo | キラー側：アルファ／サバイバー側：Bravo | Distinguish team assignments from character picks. |
| 78, 161 | 第1試合 1本目結果 | 第1試合・1本目の結果 | Match the natural UI heading. |
| 79 | 第1試合結果 | 第1試合の結果 | Match the UI heading. |
| 165 | 第1試合1本目 | 第1試合・1本目 | Separate the numbers when space permits. |
| 187–188 | アルファ：発電機：3／フック段階：8／初吊り：4 | アルファ（発電機：3／フック段階：8／初吊り：4） | Separate the team from its stats. The half result already does this. |
| 84, 188 | Bravoの勝利（シリーズ 0-1） | Bravoの勝利（通算 アルファ 0-1 Bravo） | Optional. Team order stays fixed even when the second team wins. Naming both teams avoids a misleading 0-1 next to the winner. |
| 94 | [ペナ−0.5] | ［ペナルティ−0.5］ | Optional for formal posts. Keep ペナ in tight chat limits. |

### Example after editing

> 【準決勝】第1試合・1本目の結果｜キラー側：アルファ（フック段階：8／初吊り：4）｜サバイバー側：Bravo（発電機：3）

## Interface

Line numbers refer to [ja.ts](apps/web/src/i18n/ja.ts). Each row is a proposed replacement. The vertical bars in the player example are literal input separators.


### Correct first

| Key and line | Current | Suggested | Why |
|---|---|---|---|
| `texts.noHalf` L509 | まだありません。先にこの本のキラー側を設定してください。 | 先に、このハーフでキラー側を担当するチームを選んでください。 | この本 reads as “this book.” The missing team is the actionable issue. |
| `texts.casterHint` L503 | あなたの遅延後の表示から生成されるため、チャットに投稿しても配信のネタバレになりません。勝者はスタッフが宣言した後にのみ表示されます。 | 現在の表示内容をもとに文章を作成します。配信より先の情報が含まれていないか、投稿前に確認してください。勝者はスタッフが登録すると表示されます。 | The caster can advance past the delay. Avoid a blanket guarantee. |
| `caster.delayedNote` L324 | このページの表示はすべてディレイ後の状態です。 | 通常は、設定したディレイに合わせて情報が表示されます。 | Allows for manual advancement. |
| `input.matchupUndeclared` L258 | 全試合の結果が出そろったか、勝敗差が確定しましたが、対戦の勝者がまだ宣言されていません。 | 全試合が終了したか、残りの試合で逆転できなくなりました。対戦の勝者はまだ登録されていません。 | The lead can still change. The check is whether the trailing team can catch up, or all results are in. |
| `teams.playersHint` L160 | 1行に1人。表記ゆれ指定：基本 \| EN \| JA | 選手名は1行に1人ずつ入力してください。言語別に指定する場合は「基本表記 \| 英語表記 \| 日本語表記」の順に入力します。 | 表記ゆれ suggests inconsistent spelling. These are localized names. |
| `input.shortcuts` L278 | ショートカット：1〜9 = n番目のパッドを＋、Shift+1〜9 = − | 数字キー（1〜9）で対応するカウンターを1増やし、Shift＋数字キーで1減らします。タイマーの場合は開始と停止を切り替えます。 | Remove the unexplained n and cover timers. |
| `links.apiNoPage` L456 | APIキーにはページがありません。ベースURLにトークンをBearerヘッダーで付けて呼び出してください。 | APIキー専用の画面はありません。APIにリクエストを送る際は、Authorizationヘッダーに「Bearer &lt;token&gt;」を指定してください。 | Bearer is the scheme. The header is Authorization. |
| `err.cannot_revoke_self` L386 | 自分のリンクは失効できません | 自分のリンクを失効させることはできません | 失効する is intransitive. |
| `conn.open` L56 | ライブ | 接続済み | ライブ can be mistaken for 配信中. |
| `ov.pickedBy` L335 | キラー選択：{team} | キラーを選んだチーム：{team} | This value is the selecting team, even when the character is unknown. |

### Tournament setup and scoring

| Key and line | Current | Suggested | Why |
|---|---|---|---|
| `landing.body` L6 | カウンターをリアルタイムで記録し、すべての操作を取り消し可能な履歴として残します。結果の宣言と、配信ディレイに安全なオーバーレイに対応。各役割は秘密のリンクで利用でき、アカウントは不要です。 | 試合の成績をリアルタイムで記録し、結果を登録できます。操作履歴から入力を取り消すこともできます。オーバーレイは配信のディレイに合わせて表示できます。役割ごとの専用リンクで利用でき、アカウントは不要です。 | Replace the literal 配信ディレイに安全 and 秘密のリンク. |
| `settings.metricSide` L105 | 記録される陣営 | 成績を記録する陣営 | Clarify what gets recorded. |
| `settings.penaltyOn` L111 | ルール違反にフック段階のペナルティを使う | ルール違反時にフック段階を増減する | Describe the setting directly. |
| `settings.penaltyHint` L113 | 入力スタッフが1本ごとに設定します。キラー側への罰則はフック段階を減らし、サバイバー側への罰則はキラー側チームのフック段階を増やします。1回のタップで1単位ずつ変わり、別の値も入力できます。単位を変えても、入力済みのペナルティは変わりません。 | 入力担当者がハーフごとに設定します。キラー側が違反した場合はキラー側のフック段階から減算し、サバイバー側が違反した場合はキラー側のフック段階に加算します。タップするたびに設定した単位で増減します。数値の直接入力も可能です。単位を変更しても、入力済みのペナルティには影響しません。 | Make the affected side explicit in both cases. |
| `pools.pickerFirst` L131 | キラーを選んだチームが1本目にキラーをプレイする | キラーを選んだチームが1本目のキラー側を担当する | Avoid repeating キラーを. |
| `pools.pickerFirstHint` L132 | 選んだチームは「対戦」で試合ごとに設定します。キラー側は自動で入り、順番を変えるときは確認が表示されます。オンにしても、設定済みのキラー側は変わりません。 | 「対戦」で、試合ごとにキラーを選んだチームを指定します。キラー側は自動で設定され、順番を変更すると確認画面が表示されます。すでに設定したキラー側は変わりません。 | 自動で入り has no clear object. |
| `matchups.picks` L198 | 試合ごとのキラー・マップ・先にキラーをするチーム | 試合ごとの使用キラー・マップ・1本目のキラー側 | Avoid キラーをする. |
| `matchups.firstKiller` L200 | 先にキラー | 1本目のキラー側 | Identify the team. |
| `input.confirmAgainstRule` L244 | キラーを選んだのは{picker}なので、大会ルールでは{picker}が1本目のキラーです。\n\n{first}を先にキラーにしますか？ | 大会ルールでは、キラーを選んだ{picker}が1本目のキラー側を担当します。\n\nルールとは異なりますが、{first}を1本目のキラー側に設定しますか？ | State the exception once and identify the proposed team. |
| `input.againstRule` L245 | 大会ルールと順番が異なります：キラーを選んだ{picker}が2本目にキラーをプレイします。 | 大会ルールと順番が異なります。キラーを選んだ{picker}が2本目のキラー側を担当します。 | Match the confirmation. |
| `input.forceTake` L229 | 強制的に担当 | 担当を強制的に引き継ぐ | Complete the action label. |
| `input.hideDone` L226 | 決着済みを隠す | 勝者が決まった対戦を非表示 | Name what will be hidden. |
| `input.winnerTrails` L259 | 宣言された対戦の勝者は、試合の勝利数が相手より少なくなっています。意図どおりか確認してください。 | 勝者として登録したチームの勝利数が、相手チームを下回っています。登録内容を確認してください。 | Shorten the warning. |
| `groups.generateRR` L177 | 総当たりを生成 | 総当たりの対戦を作成 | Name what is created. |
| `groups.generated` L178 | {n} 件の対戦を作成しました（既存 {skipped} 件） | 対戦を{n}件作成しました。作成済みの{skipped}件はスキップしました。 | Distinguish new and skipped counts. |
| `matchups.contextHint` L197 | 基本を空にするとグループ／ステージ名を使用 | 「基本」が空欄の場合は、グループ名またはステージ名を使用します。 | Identify the field. |
| `slot.winnerShort` L567 | 勝者 {m} | {m}の勝者 | Natural Japanese word order. |
| `slot.loserShort` L568 | 敗者 {m} | {m}の敗者 | Same as above. |

### Results terminology

| Key and line | Current | Suggested | Why |
|---|---|---|---|
| `results.declare` L214 | 結果を宣言 | 結果を登録 | Use 登録 for staff recording an outcome. 宣言 suggests a public announcement. If the tournament deliberately uses 宣言, keep it consistently. |
| `results.saved` L221 | 結果を宣言しました | 結果を登録しました | Match the button. |
| `results.note` L220 | ツールが順位を決めることはありません。勝敗は宣言済みの対戦勝者の集計で、順位と進出はスタッフが宣言します。 | 勝敗数は、各対戦で登録された勝者をもとに集計します。順位は自動では決まりません。スタッフが順位と次のステージに進出するチームを登録してください。 | Separate automatic counts from staff decisions. |
| `matchups.declared` L209 | 宣言済み：{team} | 勝者：{team} | Name what was recorded. |
| `desc.stage.declareResults` L300 | ステージ結果を宣言 | ステージの結果を登録 | Match the button. |
| `texts.audienceHint` L502 | 視聴者向けの結果（配信チャット、SNS投稿）。勝者はスタッフが宣言した後にのみ表示されます。 | 配信チャットやSNSに投稿できる試合結果です。勝者はスタッフが登録すると表示されます。 | Avoid the literal passive. |
| `bracket.resetHint` L445 | リセット戦を行うかどうかはツールでは判断しません。行う場合は結果を宣言し、不要なら削除してください。 | リセット戦が必要かどうかはスタッフが判断してください。実施した場合は結果を登録し、不要な場合はリセット戦を削除してください。 | Make the action explicit. |

### Broadcast and sharing

| Key and line | Current | Suggested | Why |
|---|---|---|---|
| `caster.focus` L306 | 表／トーナメント表の対象 | 表示するステージ・グループ | The menu lists stages and groups. |
| `caster.confirmLower` L311 | ディレイを {from}秒 から {to}秒 に下げると、視聴者に予定より早く情報が出る可能性があります。続けますか？ | ディレイを{from}秒から{to}秒に短縮すると、予定より早く視聴者に情報が伝わる可能性があります。続けますか？ | Use 短縮 for a duration. |
| `caster.confirmStep` L317 | ディレイの範囲を超えて進めます。視聴者に早く情報が出る可能性があります。続けますか？ | 設定したディレイより先の情報が視聴者に表示されます。続けますか？ | State the consequence directly. |
| `caster.ahead` L319 | ディレイより先行中 — ネタバレ注意 | ディレイ設定より先の情報を表示中（ネタバレ注意） | Identify what is ahead. |
| `live.auto` L439 | 配信中マーカーなし — オーバーレイは第{game}試合 · {half}本目と推定 | 配信中の指定なし（オーバーレイの自動判定：第{game}試合・{half}本目） | Replace the dangling と推定. |
| `live.hint` L440 | 別のハーフでカウンター・タイマー・キラー側を操作すると、配信中マーカーがそこへ移動します。 | 別のハーフでカウンターやタイマーを操作したり、キラー側を変更したりすると、そのハーフが配信中に切り替わります。 | Use a natural verb for each control. |
| `png.hint` L534 | 選択中のシーンを、オーバーレイと同じ内容（あなたの遅延後の表示）で1920×1080で書き出します。 | 選択中のシーンを1920×1080のPNG画像として書き出します。内容はオーバーレイの表示と同じです。 | Remove the repeated で and あなたの遅延後の表示. |
| `layout.hint` L544 | 1920×1080のオーバーレイ上での小型シーン（スコアボード）の位置。全画面シーンには適用されません。 | 1920×1080のオーバーレイ上で、スコアボードの表示位置を調整できます。全画面のシーンには適用されません。 | 小型シーン is unnecessary. |
| `private.footerHint` L527 | すべての試合案内の末尾に追加されます（ルール、チェックイン方法など）。スタッフ専用：キャスター、オーバーレイ、APIキーには送られません。 | すべての試合案内の末尾に追加されます。ルールやチェックイン方法などを入力してください。この欄はスタッフ専用です。実況者の画面やオーバーレイには表示されず、APIでも取得できません。 | Match 実況者 and avoid saying the text is sent to an API key. |

### Links, rehearsal and data

| Key and line | Current | Suggested | Why |
|---|---|---|---|
| `links.title` L140 | 役割リンク | 役割別リンク | More idiomatic category label. |
| `links.revokedHint` L452 | 失効したリンク（インポートしたエクスポートに含まれていたリンクを含む）は履歴にラベルが残り、再発行すると新しいURLで使えます。 | 失効したリンクも、ラベルは履歴に残ります。インポートしたリンクも含め、再発行すると新しいURLで利用できます。 | Remove the nested phrase インポートしたエクスポート. |
| `rehearsal.note` L400 | サンドボックスのコピーです。ここでの操作は本番に影響せず、期限が来ると自動で削除されます。 | 本番イベントのリハーサル用コピーです。ここでの操作は本番に影響しません。有効期限が切れるとコピーは自動で削除されます。 | Specify what is deleted. |
| `rehearsal.includeOverrides` L406 | スロットの手動指定も含める | 手動で指定した対戦枠もコピーする | Match 枠A and 枠B. |
| `rehearsal.expiresIn` L558 | 残り{t}で失効（{at}） | あと{t}で期限切れ（{at}） | Avoid 残り…で失効. |
| `export.download` L416 | エクスポートをダウンロード（JSON） | イベントデータをダウンロード（JSON） | Name the file contents. |
| `export.done` L417 | エクスポートをダウンロードしました | イベントデータをダウンロードしました | Match the button. |
| `docs.delayBody` L464 | レスポンスには「現在時刻 − ディレイ」より新しいログは含まれないため、APIキーから配信のネタバレは起きません。各キーには主催者が設定した最小ディレイがあり、?delay=&lt;ミリ秒&gt; でより長いディレイは指定できますが、短くはできません。 | APIが返すのは、現在時刻からディレイ分だけさかのぼった時点までのログです。主催者はAPIキーごとに最小ディレイを設定します。?delay=&lt;ミリ秒&gt; でディレイを延長できますが、設定された最小値より短くすることはできません。 | Describe the time cutoff without promising it matches every stream. |
| `docs.snapshotEx` L467 | ディレイ地点での全状態 | ディレイを反映した時点の全データ | Avoid ディレイ地点. |
