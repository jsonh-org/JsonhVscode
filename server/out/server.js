"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_1 = require("vscode-languageserver/node");
const vscode_languageserver_textdocument_1 = require("vscode-languageserver-textdocument");
const jsonh_reader_1 = __importDefault(require("jsonh-ts/build/jsonh-reader"));
const jsonh_reader_options_1 = __importDefault(require("jsonh-ts/build/jsonh-reader-options"));
const jsonh_version_1 = __importDefault(require("jsonh-ts/build/jsonh-version"));
const json_token_type_1 = __importDefault(require("jsonh-ts/build/json-token-type"));
const jsonh_number_parser_1 = __importDefault(require("jsonh-ts/build/jsonh-number-parser"));
const result_1 = __importDefault(require("jsonh-ts/build/result"));
// Create a connection for the server, using Node's IPC as a transport.
// Also include all preview / proposed LSP features.
const connection = (0, node_1.createConnection)(node_1.ProposedFeatures.all);
// Create a simple text document manager.
const documents = new node_1.TextDocuments(vscode_languageserver_textdocument_1.TextDocument);
let hasConfigurationCapability = false;
let hasWorkspaceFolderCapability = false;
const nonRedundantEscapesInStrings = [
    '\\',
    'b',
    'f',
    'n',
    'r',
    't',
    'v',
    '0',
    'a',
    'e',
    'u',
    'x',
    'U',
    '\n',
    '\r',
    '\u2028',
    '\u2029',
];
const nonRedundantEscapesInQuotelessStrings = [
    ',',
    ':',
    '[',
    ']',
    '{',
    '}',
    '/',
    '#',
    '"',
    '\'',
    '@',
];
const nonRedundantEscapesAtStartOfQuotelessStrings = [
    '0',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '.',
    '+',
    '-',
];
const nonRedundantKeywordEscapesInQuotelessStrings = [
    "null",
    "true",
    "false",
];
const whitespaceChars = [
    '\u0020', '\u00A0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005',
    '\u2006', '\u2007', '\u2008', '\u2009', '\u200A', '\u202F', '\u205F', '\u3000', '\u2028',
    '\u2029', '\u0009', '\u000A', '\u000B', '\u000C', '\u000D', '\u0085',
];
function trimAny(input, trimChars) {
    let start = 0;
    let end = input.length;
    while (start < end && trimChars.includes(input.at(start))) {
        start++;
    }
    while (end > start && trimChars.includes(input.at(end - 1))) {
        end--;
    }
    return input.slice(start, end);
}
connection.onInitialize((params) => {
    const capabilities = params.capabilities;
    // Does the client support the `workspace/configuration` request?
    // If not, we fall back using global settings.
    hasConfigurationCapability = !!(capabilities.workspace && !!capabilities.workspace.configuration);
    hasWorkspaceFolderCapability = !!(capabilities.workspace && !!capabilities.workspace.workspaceFolders);
    const result = {
        capabilities: {
            textDocumentSync: node_1.TextDocumentSyncKind.Incremental,
            // Tell the client that this server supports code completion.
            completionProvider: {
                resolveProvider: true
            },
            diagnosticProvider: {
                interFileDependencies: false,
                workspaceDiagnostics: false
            }
        }
    };
    if (hasWorkspaceFolderCapability) {
        result.capabilities.workspace = {
            workspaceFolders: {
                supported: true
            }
        };
    }
    return result;
});
connection.onInitialized(() => {
    if (hasConfigurationCapability) {
        // Register for all configuration changes.
        connection.client.register(node_1.DidChangeConfigurationNotification.type, undefined);
    }
});
// The global settings, used when the `workspace/configuration` request is not supported by the client
const defaultSettings = {
    enable: true,
    jsonhVersion: "Latest",
    checkDuplicateProperties: true,
    checkNestedBracelessObjects: true,
    checkRedundantEscapeSequences: true,
};
let globalSettings = defaultSettings;
// Cache the settings of all open documents
const documentSettings = new Map();
connection.onDidChangeConfiguration(change => {
    if (hasConfigurationCapability) {
        // Reset all cached document settings
        documentSettings.clear();
    }
    else {
        globalSettings = ((change.settings.jsonhLanguageServer || defaultSettings));
    }
    // Refresh the diagnostics since the settings could have changed
    connection.languages.diagnostics.refresh();
});
function getDocumentSettings(resource) {
    if (!hasConfigurationCapability) {
        return Promise.resolve(globalSettings);
    }
    let result = documentSettings.get(resource);
    if (!result) {
        result = connection.workspace.getConfiguration({
            scopeUri: resource,
            section: 'jsonhLanguageServer'
        });
        documentSettings.set(resource, result);
    }
    return result;
}
// Only keep settings for open documents
documents.onDidClose((event) => {
    documentSettings.delete(event.document.uri);
});
connection.languages.diagnostics.on(async (params) => {
    const document = documents.get(params.textDocument.uri);
    if (document !== undefined) {
        return {
            kind: node_1.DocumentDiagnosticReportKind.Full,
            items: await validateTextDocument(document)
        };
    }
    else {
        // We don't know the document. We can either try to read it from disk
        // or we don't report problems for it.
        return {
            kind: node_1.DocumentDiagnosticReportKind.Full,
            items: []
        };
    }
});
// The content of a text document has changed. This event is emitted
// when the text document first opened or when its content has changed.
documents.onDidChangeContent((change) => {
    validateTextDocument(change.document);
});
async function validateTextDocument(textDocument) {
    const settings = await getDocumentSettings(textDocument.uri);
    const diagnostics = [];
    const textDocumentText = textDocument.getText();
    // Create JsonhReader
    const jsonhReader = jsonh_reader_1.default.fromString(textDocumentText, new jsonh_reader_options_1.default({
        version: jsonh_version_1.default[settings.jsonhVersion],
        parseSingleElement: true,
    }));
    // Get start index of first token after skipping whitespace
    jsonhReader.hasToken();
    let startTokenCharCounter = jsonhReader.charCounter;
    // Parse methods
    const currentElements = [];
    let currentPropertyName = null;
    const submitElement = function (element) {
        // Root value
        if (currentElements.length === 0) {
            return true;
        }
        // Array item
        if (currentPropertyName === null) {
            const array = currentElements.at(-1);
            array.push(element);
            return false;
        }
        // Object property
        else {
            const object = currentElements.at(-1);
            object[currentPropertyName] = element;
            currentPropertyName = null;
            return false;
        }
    };
    const startElement = function (element) {
        submitElement(element);
        currentElements.push(element);
    };
    const parseElement = function () {
        // Read each JsonhToken
        for (const tokenResult of jsonhReader.readElement()) {
            // Check read error
            if (tokenResult.isError) {
                // Report read error
                const readErrorDiagnostic = {
                    severity: node_1.DiagnosticSeverity.Error,
                    range: {
                        start: textDocument.positionAt(startTokenCharCounter),
                        end: textDocument.positionAt(jsonhReader.charCounter),
                    },
                    message: `Error: ${tokenResult.error.message}`,
                    source: 'JSONH',
                };
                diagnostics.push(readErrorDiagnostic);
                return result_1.default.fromError(new Error());
            }
            switch (tokenResult.value.jsonType) {
                // Null
                case json_token_type_1.default.Null: {
                    const element = null;
                    if (submitElement(element)) {
                        return result_1.default.fromValue(element);
                    }
                    break;
                }
                // True
                case json_token_type_1.default.True: {
                    const element = true;
                    if (submitElement(element)) {
                        return result_1.default.fromValue(element);
                    }
                    break;
                }
                // False
                case json_token_type_1.default.False: {
                    const element = false;
                    if (submitElement(element)) {
                        return result_1.default.fromValue(element);
                    }
                    break;
                }
                // String
                case json_token_type_1.default.String: {
                    // Report redundant escape sequences
                    if (settings.checkRedundantEscapeSequences) {
                        const rawString = trimAny(textDocument.getText({
                            start: textDocument.positionAt(startTokenCharCounter),
                            end: textDocument.positionAt(jsonhReader.charCounter),
                        }), whitespaceChars);
                        if (!rawString.startsWith('@')) {
                            const isQuotelessString = !rawString.startsWith('"') && !rawString.startsWith('\'');
                            let searchIndex = 0;
                            while (true) {
                                // Find escape sequence
                                if (searchIndex >= rawString.length) {
                                    break;
                                }
                                searchIndex = rawString.indexOf('\\', searchIndex);
                                if (searchIndex < 0) {
                                    break;
                                }
                                // Check if escape sequence is redundant
                                if (searchIndex + 1 < rawString.length
                                    && !nonRedundantEscapesInStrings.includes(rawString[searchIndex + 1])
                                    && !(isQuotelessString && nonRedundantEscapesInQuotelessStrings.includes(rawString[searchIndex + 1]))
                                    && !(searchIndex == 0 && isQuotelessString && nonRedundantEscapesAtStartOfQuotelessStrings.includes(rawString[searchIndex + 1]))
                                    && !(isQuotelessString && nonRedundantKeywordEscapesInQuotelessStrings.includes(rawString.slice(0, searchIndex) + rawString.slice(searchIndex + 1)))) {
                                    // Report redundant escape sequence warning
                                    const redundantEscapeSequenceDiagnostic = {
                                        severity: node_1.DiagnosticSeverity.Warning,
                                        range: {
                                            start: textDocument.positionAt(startTokenCharCounter + searchIndex),
                                            end: textDocument.positionAt(startTokenCharCounter + searchIndex + 2),
                                        },
                                        message: `Redundant escape sequence - character will be included literally`,
                                        source: 'JSONH',
                                    };
                                    diagnostics.push(redundantEscapeSequenceDiagnostic);
                                }
                                // Move past escape sequence char
                                searchIndex += 2;
                            }
                        }
                    }
                    const element = tokenResult.value.value;
                    if (submitElement(element)) {
                        return result_1.default.fromValue(element);
                    }
                    break;
                }
                // Number
                case json_token_type_1.default.Number: {
                    const result = jsonh_number_parser_1.default.parse(tokenResult.value.value);
                    if (result.isError) {
                        // Report number parse error
                        const numberParseErrorDiagnostic = {
                            severity: node_1.DiagnosticSeverity.Error,
                            range: {
                                start: textDocument.positionAt(startTokenCharCounter),
                                end: textDocument.positionAt(jsonhReader.charCounter),
                            },
                            message: `Error: ${tokenResult.error.message}`,
                            source: 'JSONH',
                        };
                        diagnostics.push(numberParseErrorDiagnostic);
                        return result_1.default.fromError(new Error());
                    }
                    const element = result.value;
                    if (submitElement(element)) {
                        return result_1.default.fromValue(element);
                    }
                    break;
                }
                // Start Object
                case json_token_type_1.default.StartObject: {
                    const element = {};
                    startElement(element);
                    break;
                }
                // Start Array
                case json_token_type_1.default.StartArray: {
                    const element = [];
                    startElement(element);
                    break;
                }
                // End Object/Array
                case json_token_type_1.default.EndObject:
                case json_token_type_1.default.EndArray: {
                    // Nested element
                    if (currentElements.length > 1) {
                        currentElements.pop();
                    }
                    // Root element
                    else {
                        return result_1.default.fromValue(currentElements.at(-1));
                    }
                    break;
                }
                // Property Name
                case json_token_type_1.default.PropertyName: {
                    currentPropertyName = tokenResult.value.value;
                    break;
                }
                // Comment
                case json_token_type_1.default.Comment: {
                    break;
                }
                // Not Implemented
                default: {
                    throw new Error("Token type not implemented");
                }
            }
            // Check duplicate property name
            if (settings.checkDuplicateProperties) {
                switch (tokenResult.value.jsonType) {
                    case json_token_type_1.default.PropertyName: {
                        const object = currentElements.at(-1);
                        if (Object.hasOwn(object, tokenResult.value.value)) {
                            // Report duplicate property name warning
                            const duplicatePropertyDiagnostic = {
                                severity: node_1.DiagnosticSeverity.Warning,
                                range: {
                                    start: textDocument.positionAt(startTokenCharCounter),
                                    end: textDocument.positionAt(jsonhReader.charCounter),
                                },
                                message: `Duplicate property - original will be replaced`,
                                source: 'JSONH',
                            };
                            diagnostics.push(duplicatePropertyDiagnostic);
                        }
                    }
                }
            }
            // Check nested braceless object
            if (settings.checkNestedBracelessObjects) {
                if (tokenResult.value.jsonType === json_token_type_1.default.StartObject) {
                    if (currentElements.length > 1) {
                        if (textDocumentText.at(jsonhReader.charCounter - 1) !== '{') {
                            // Report nested braceless object warning
                            const nestedBracelessObjectDiagnostic = {
                                severity: node_1.DiagnosticSeverity.Warning,
                                range: {
                                    start: textDocument.positionAt(startTokenCharCounter),
                                    end: textDocument.positionAt(jsonhReader.charCounter),
                                },
                                message: `Braceless objects should only be used at the root level`,
                                source: 'JSONH',
                            };
                            diagnostics.push(nestedBracelessObjectDiagnostic);
                        }
                    }
                }
            }
            // Get start index of token after skipping whitespace
            jsonhReader.hasToken();
            startTokenCharCounter = jsonhReader.charCounter;
        }
        // Report end of input error
        const endOfInputErrorDiagnostic = {
            severity: node_1.DiagnosticSeverity.Error,
            range: {
                start: textDocument.positionAt(startTokenCharCounter),
                end: textDocument.positionAt(jsonhReader.charCounter),
            },
            message: "Expected token, got end of input",
            source: 'JSONH',
        };
        diagnostics.push(endOfInputErrorDiagnostic);
        return result_1.default.fromError(new Error());
    };
    // Parse element
    let parseResult = parseElement();
    // Ensure exactly one element
    if (parseResult.isValue) {
        if (jsonhReader.options.parseSingleElement) {
            for (const token of jsonhReader.readEndOfElements()) {
                if (token.isError) {
                    const endOfElementsErrorDiagnostic = {
                        severity: node_1.DiagnosticSeverity.Error,
                        range: {
                            start: textDocument.positionAt(jsonhReader.charCounter),
                            end: textDocument.positionAt(jsonhReader.charCounter),
                        },
                        message: `Error: ${token.error.message}`,
                        source: 'JSONH',
                    };
                    diagnostics.push(endOfElementsErrorDiagnostic);
                    parseResult = result_1.default.fromError(new Error());
                }
            }
        }
    }
    return diagnostics;
}
// This handler provides the initial list of the completion items.
connection.onCompletion((_textDocumentPosition) => {
    return [];
});
// This handler resolves additional information for the item selected in
// the completion list.
connection.onCompletionResolve((item) => {
    return item;
});
connection.onRequest('jsonh/previewJson', async (params) => {
    // Get document
    const document = documents.get(params.uri);
    if (document === undefined) {
        return "Undefined document";
    }
    // Get settings
    const settings = await getDocumentSettings(params.uri);
    // Parse element as JSON
    const reader = jsonh_reader_1.default.fromString(document.getText(), new jsonh_reader_options_1.default({
        version: jsonh_version_1.default[settings.jsonhVersion],
        parseSingleElement: true,
    }));
    const result = reader.parseJson(false, "    ");
    if (result.isError) {
        return `Error: ${result.error.message}`;
    }
    return result.value;
});
// Make the text document manager listen on the connection
// for open, change and close text document events
documents.listen(connection);
// Listen on the connection
connection.listen();
//# sourceMappingURL=server.js.map