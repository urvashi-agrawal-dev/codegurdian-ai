// TypeScript test file for Phase 2 verification
// This file contains various issues that should be detected by the enhanced analysis

// ESLint should catch these
console.log("This is a console statement");
console.error("Another console statement");

// Pattern analyzer should catch these
var oldStyleVariable = "should use const/let";
if (user == null) {
    console.warn("Loose equality check");
}

// TypeScript compiler should catch these
function missingReturnType(x: number, y: number) {
    return x + y; // Missing return type annotation
}

let anyTypeVariable: any = "should avoid any type";

interface User {
    name: string;
    age: number;
}

// This should have type errors
let user: User = {
    name: "John",
    // age is missing - TypeScript should catch this
};

// Security issues that should be detected
function dangerousFunction() {
    let result = eval("2 + 2"); // Critical security issue
    document.getElementById("content")!.innerHTML = userInput; // XSS vulnerability
    return result;
}

// Array access without bounds checking
let items = ["a", "b", "c"];
console.log(items[10]); // Potential runtime error

// Function without proper error handling
function divide(a: number, b: number) {
    return a / b; // No division by zero check
}

class TestClass {
    private value: any; // Should recommend specific type
    
    constructor(val: any) { // Missing parameter type specificity
        this.value = val;
    }
    
    // Method without return type
    getValue() {
        return this.value;
    }
    
    // Method with potential null reference
    processUser(user: User) {
        console.log(user.name.toUpperCase()); // Potential null reference
    }
}

// Export statement for module
export { TestClass, dangerousFunction };

// This should trigger multiple analyzer findings:
// 1. Pattern analyzer: console.log, var, ==, eval, innerHTML, array access
// 2. ESLint: console statements, var usage, eval usage
// 3. TypeScript: missing return types, any types, incomplete interface implementation