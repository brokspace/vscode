// Brokspace for VS Code. SPDX-License-Identifier: MIT

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
    type ConfigProblem,
    type Cursor,
    configProblems,
    cursorAt,
    modelOf,
    type Suggestion,
    schemaValues,
    suggestions,
    yamlScalar,
} from './core/brok-yml';
import { isLocal, providerKind } from './core/models';
import type { BrokspaceModel } from './model';

const t = vscode.l10n.t;
const SELECTOR: vscode.DocumentSelector = { pattern: '**/brok.yml' };
/** Brings schema validation, hovers and key completion from the contributed `yamlValidation`. */
const YAML_EXTENSION = 'redhat.vscode-yaml';
/** How long a provider's model list is reused while typing. */
const MODELS_MS = 30_000;

/** Completions and checks for `brok.yml` beyond its schema (brokspace/vscode#152). */
export function registerBrokYml(context: vscode.ExtensionContext, model: BrokspaceModel): vscode.Disposable[] {
    let schema: object | undefined;
    const readSchema = (): object => {
        schema ??= JSON.parse(fs.readFileSync(path.join(context.extensionPath, 'schemas', 'brok.schema.json'), 'utf8')) as object;
        return schema;
    };
    const lists = new Map<string, { at: number; values: Promise<Suggestion[]> }>();

    /**
     * The models brok lists for a provider of this workspace's saved brok.yml.
     * Only for a server on this machine or an agent CLI (which brok does not
     * start), so that typing never sends a request elsewhere; Settings > AI
     * Models lists the models of a hosted API.
     */
    const models = async (document: vscode.TextDocument, name: string): Promise<Suggestion[]> => {
        const root = model.ready ? model.root : undefined;
        if (!root || path.relative(path.join(root, '.brokspace', 'brok.yml'), document.uri.fsPath) !== '') {
            return [];
        }
        const config = await model.brok.config(root);
        const provider = config.llm.providers[name];
        if (!provider || !(providerKind(provider) === 'cli' || isLocal(provider))) {
            return [];
        }
        const key = JSON.stringify([root, name, provider]);
        let list = lists.get(key);
        if (!list || Date.now() - list.at > MODELS_MS) {
            const values = model.brok
                .llmModels(root, name)
                .then((catalogs) => (catalogs[0]?.models ?? []).map((value): Suggestion => ({ value, source: 'model' })));
            list = { at: Date.now(), values };
            lists.set(key, list);
            values.catch(() => lists.delete(key));
        }
        return list.values;
    };

    const completions = vscode.languages.registerCompletionItemProvider(
        SELECTOR,
        {
            async provideCompletionItems(document, position, _token, request) {
                const text = document.getText();
                const cursor = cursorAt(text.split(/\r?\n/), position.line, position.character);
                // A space typed to indent a line is not a question: a list that Enter accepts would be in the way.
                if (!cursor || (cursor.at === 'key' && request.triggerKind === vscode.CompletionTriggerKind.TriggerCharacter)) {
                    return [];
                }
                const shards = (model.ready?.status.shards ?? []).map((shard) => shard.name);
                const found = suggestions(cursor, text, shards);
                const provider = modelOf(cursor);
                if (provider) {
                    // An older brok has no `llm models`, and an unsaved provider is not one yet: nothing to offer.
                    found.push(...(await models(document, provider).catch(() => [])));
                }
                if (!vscode.extensions.getExtension(YAML_EXTENSION)) {
                    found.push(...schemaValues(cursor, readSchema()));
                }
                return found.map((suggestion, index) => item(document, position, cursor, suggestion, index));
            },
        },
        ' ',
        '[',
    );

    const diagnostics = vscode.languages.createDiagnosticCollection('brok.yml');
    const check = (document: vscode.TextDocument): void => {
        if (!vscode.languages.match(SELECTOR, document)) {
            return;
        }
        diagnostics.set(
            document.uri,
            configProblems(document.getText()).map((problem) => {
                const range = new vscode.Range(document.positionAt(problem.start), document.positionAt(problem.end));
                const diagnostic = new vscode.Diagnostic(range, problemText(problem), vscode.DiagnosticSeverity.Warning);
                diagnostic.source = 'Brokspace';
                return diagnostic;
            }),
        );
    };
    vscode.workspace.textDocuments.forEach(check);

    return [
        completions,
        diagnostics,
        vscode.workspace.onDidOpenTextDocument(check),
        vscode.workspace.onDidChangeTextDocument((event) => check(event.document)),
        vscode.workspace.onDidCloseTextDocument((document) => diagnostics.delete(document.uri)),
    ];
}

function item(
    document: vscode.TextDocument,
    position: vscode.Position,
    cursor: Cursor,
    suggestion: Suggestion,
    index: number,
): vscode.CompletionItem {
    const kind = cursor.at === 'key' ? vscode.CompletionItemKind.Property : vscode.CompletionItemKind.Value;
    const completion = new vscode.CompletionItem(suggestion.value, kind);
    completion.detail = detail(suggestion.source);
    completion.range = new vscode.Range(position.line, cursor.start, position.line, cursor.end);
    completion.sortText = String(index).padStart(4, '0');
    const typed = document.lineAt(position.line).text.slice(cursor.start, cursor.end);
    const quote = /^["']/.exec(typed)?.[0] ?? '';
    // Booleans and numbers of the schema are meant as such; any other value is a string.
    const value = suggestion.source === 'schema' ? suggestion.value : yamlScalar(suggestion.value);
    completion.insertText = quote ? `${quote}${suggestion.value}${quote}` : value;
    completion.filterText = `${quote}${suggestion.value}`;
    if (cursor.at === 'key' && !document.lineAt(position.line).text.slice(cursor.end).startsWith(':')) {
        // A role takes a provider on the same line: offer it next. A shard takes a block below.
        const role = suggestion.source === 'role';
        completion.insertText = role ? `${suggestion.value}: ` : `${suggestion.value}:`;
        completion.command = role ? { command: 'editor.action.triggerSuggest', title: '' } : undefined;
    }
    return completion;
}

function detail(source: Suggestion['source']): string {
    switch (source) {
        case 'provider':
            return t('Model provider in this file');
        case 'local':
            return t('Model provider on this machine');
        case 'cli':
            return t('Agent CLI');
        case 'model':
            return t('Model listed by brok');
        case 'shard':
            return t('Installed shard');
        case 'role':
            return t('Model role');
        case 'schema':
            return t('Allowed value');
    }
}

function problemText({ code, args }: ConfigProblem): string {
    const [first = '', second = ''] = args;
    switch (code) {
        case 'default-unknown':
            return t('llm.default names "{0}", which is not in llm.providers.', first);
        case 'fallback-unknown':
            return t('llm.fallback names "{0}", which is not in llm.providers.', first);
        case 'fallback-remote':
            return t('llm.fallback "{0}" must run on this machine (a localhost address).', first);
        case 'fallback-repeated':
            return t('llm.fallback lists "{0}" more than once.', first);
        case 'role-unknown':
            return t('llm.roles.{0} is not a role. Use one of: {1}.', first, second);
        case 'role-provider-unknown':
            return t('llm.roles.{0} names "{1}", which is not in llm.providers.', first, second);
    }
}
