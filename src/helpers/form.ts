/**
 * Fields as a server reads them from a form or a query string: every value is its text, as the application gave it
 * (`true` stays `true`: a PHP application that wants `1` passes `1`) — a date its ISO string, as in a JSON body —, a
 * list stays a list, an object an object; null, undefined, an empty list and an empty object are left out. The socket
 * carries a query string in this shape, as REST gives it to the server.
 */
export function formFields(data: object): Record<string, unknown> {
    const fields: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(data)) {
        const field = formValue(value);
        if (field !== undefined) {
            fields[name] = field;
        }
    }
    return fields;
}

/**
 * A form body or a query string in the form PHP applications use, read by PHP's own parser: a list of values is
 * `tags[]=a&tags[]=b`, a list of objects or of lists keeps its indexes (`lines[1][qty]=2`, `matrix[0][]=1`), an object
 * opens brackets (`address[city]=Lyon`); the values are those of formFields().
 */
export function encodeForm(data: object): URLSearchParams {
    const form = new URLSearchParams();
    for (const [name, field] of Object.entries(formFields(data))) {
        appendField(form, name, field);
    }
    return form;
}

function formValue(value: unknown): unknown {
    let field: unknown = undefined;
    if (Array.isArray(value) === true) {
        const list = (value as unknown[])
            .map((item) => formValue(item))
            .filter((item) => item !== undefined);
        field = list.length > 0 ? list : undefined;
    } else if (value instanceof Date) {
        field = value.toISOString();
    } else if (typeof value === 'object' && value !== null) {
        const fields = formFields(value);
        field = Object.keys(fields).length > 0 ? fields : undefined;
    } else if (value !== null && value !== undefined) {
        field = String(value);
    }
    return field;
}

/**
 * The fields are those of formFields(): text, lists and objects. In a list, an object or a list keeps its index — with
 * `[]`, PHP would open a new element at each of its fields.
 */
function appendField(form: URLSearchParams, name: string, field: unknown): void {
    if (Array.isArray(field) === true) {
        const list = field as unknown[];
        const indexed = list.some((item) => typeof item === 'object');
        list.forEach((item, index) => {
            appendField(form, indexed === true ? `${name}[${index}]` : `${name}[]`, item);
        });
    } else if (typeof field === 'object') {
        for (const [key, item] of Object.entries(field as object)) {
            appendField(form, `${name}[${key}]`, item);
        }
    } else {
        form.append(name, field as string);
    }
}
